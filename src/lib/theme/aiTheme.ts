import { resolveActiveAiProvider } from "@/components/ai/AiAssistantDrawer";
import * as aiApi from "@/lib/tauri/aiApi";
import type { Locale } from "@/types";
import type { AiProviderConfig, AiSettings, DiscoveredAgent } from "@/types/ai";
import type { AppThemeTokens, CustomAppTheme } from "@/types/theme";

import {
  inferThemeModeFromTokens,
  sanitizeCodeTheme,
  THEME_TOKEN_CSS_VAR_MAP,
} from "./applyTheme";
import { ensureAccessibleThemeTokens, normalizeHexColor } from "./contrast";

export interface GenerateThemeWithAiOptions {
  prompt: string;
  aiSettings: AiSettings;
  discoveredAgents?: DiscoveredAgent[];
  locale?: Locale;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const THEME_SYSTEM_PROMPT = [
  "You are a UI palette designer for HexoEditor, a minimalist Markdown writing workbench.",
  "Generate a cohesive, comfortable, accessible color theme matching the user's description.",
  "Return ONLY a single valid JSON object (no markdown fences, no commentary) with this exact structure:",
  "{",
  '  "name": "简短中文主题名",',
  '  "nameEn": "Short English Name",',
  '  "mode": "light" | "dark",',
  '  "recommendedCodeTheme": "github-light" | "atom-one-light" | "github-dark" | "atom-one-dark",',
  '  "tokens": {',
  '    "bgApp": "#...",',
  '    "bgSidebar": "#...",',
  '    "bgEditor": "#...",',
  '    "bgElevated": "#...",',
  '    "bgMuted": "#...",',
  '    "bgHover": "#...",',
  '    "borderSubtle": "#...",',
  '    "borderStrong": "#...",',
  '    "textPrimary": "#...",',
  '    "textSecondary": "#...",',
  '    "textMuted": "#...",',
  '    "accent": "#...",',
  '    "accentFg": "#...",',
  '    "link": "#...",',
  '    "codeBg": "#...",',
  '    "inlineCodeText": "#...",',
  '    "terminalBg": "#...",',
  '    "selection": "#..."',
  "  }",
  "}",
  "Rules:",
  "- All 18 token values MUST be 6-digit hex colors (#rrggbb).",
  "- textPrimary vs bgEditor/bgApp must have WCAG contrast >= 4.5:1.",
  "- textSecondary vs bgEditor/bgApp must have contrast >= 3.2:1.",
  "- Keep surfaces subtle and distraction-free for long-form writing.",
].join("\n");

export function isAiProviderConfigured(provider: AiProviderConfig): boolean {
  if (provider.mode === "openai_compatible" || provider.mode === "anthropic") {
    return Boolean(provider.apiKey && provider.apiKey.trim().length > 0);
  }
  if (provider.mode === "acp" || provider.mode === "cli") {
    return Boolean(provider.executable && provider.executable.trim().length > 0);
  }
  if (provider.mode === "ollama") {
    return Boolean(provider.model && provider.model.trim().length > 0);
  }
  return true;
}

export function stripMarkdownCodeFences(raw: string): string {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    text = fenced[1].trim();
  }
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}

export function parseAiGeneratedThemeResponse(
  rawResponse: string,
  userPrompt: string
): CustomAppTheme {
  const cleaned = stripMarkdownCodeFences(rawResponse);
  if (!cleaned) {
    throw new Error("AI returned an empty theme response.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Failed to parse AI theme response as valid JSON.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI theme response must be a JSON object.");
  }

  const obj = parsed as Record<string, unknown>;
  const rawTokens =
    obj.tokens && typeof obj.tokens === "object" && !Array.isArray(obj.tokens)
      ? (obj.tokens as Record<string, unknown>)
      : obj;

  const tokenKeys = Object.keys(THEME_TOKEN_CSS_VAR_MAP) as Array<
    keyof AppThemeTokens
  >;
  const normalizedInput: Partial<AppThemeTokens> = {};
  let validColorCount = 0;

  for (const key of tokenKeys) {
    const hex = normalizeHexColor(rawTokens[key]);
    if (hex) {
      normalizedInput[key] = hex;
      validColorCount += 1;
    }
  }

  if (validColorCount < 3) {
    throw new Error("AI response did not include enough valid hex color tokens.");
  }

  const mode = inferThemeModeFromTokens(normalizedInput, obj.mode);
  const tokens = ensureAccessibleThemeTokens(normalizedInput, mode);

  const fallbackLabel = userPrompt.trim().slice(0, 24) || "AI Theme";
  const name =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim().slice(0, 48)
      : fallbackLabel;
  const nameEn =
    typeof obj.nameEn === "string" && obj.nameEn.trim()
      ? obj.nameEn.trim().slice(0, 48)
      : name;

  const slug = nameEn
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const id = `ai-${slug || "palette"}-${Date.now().toString(36)}`;

  return {
    id,
    name,
    nameEn,
    mode,
    recommendedCodeTheme: sanitizeCodeTheme(obj.recommendedCodeTheme, mode),
    tokens,
    source: "ai",
    createdAt: Date.now(),
    prompt: userPrompt.trim().slice(0, 200),
  };
}

export async function generateThemeWithAi({
  prompt,
  aiSettings,
  discoveredAgents = [],
  locale = "zh-CN",
  timeoutMs = 45_000,
  signal,
}: GenerateThemeWithAiOptions): Promise<CustomAppTheme> {
  const isEn = locale === "en-US";
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt) {
    throw new Error(
      isEn ? "Please describe the theme you want." : "请输入主题风格描述。"
    );
  }

  if (signal?.aborted) {
    throw new Error(isEn ? "Theme generation cancelled." : "已取消生成主题。");
  }

  const provider = resolveActiveAiProvider(aiSettings, discoveredAgents);
  if (!isAiProviderConfigured(provider)) {
    throw new Error(
      isEn
        ? "No AI provider configured. Please set an API key or select a local ACP agent in AI Settings."
        : "尚未配置 AI 服务，请先在「AI 助手与模型」设置中填写 API Key 或选择本地 Agent。"
    );
  }

  const reqId = `theme-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const acceptedIds = new Set<string>([reqId]);
  let accumulated = "";
  let settled = false;
  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return new Promise<CustomAppTheme>((resolve, reject) => {
    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
      try {
        unlisten?.();
      } catch {
        // Ignore unlisten errors
      }
      unlisten = undefined;
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (rawText: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        resolve(parseAiGeneratedThemeResponse(rawText, trimmedPrompt));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    const onAbort = () => {
      const targetId = Array.from(acceptedIds).pop() ?? reqId;
      void aiApi.aiCancelPrompt(targetId).catch(() => {});
      fail(
        new Error(isEn ? "Theme generation cancelled." : "已取消生成主题。")
      );
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      const targetId = Array.from(acceptedIds).pop() ?? reqId;
      void aiApi.aiCancelPrompt(targetId).catch(() => {});
      fail(
        new Error(
          isEn
            ? "AI theme generation timed out. Please try again."
            : "AI 生成主题超时，请稍后重试。"
        )
      );
    }, timeoutMs);

    void (async () => {
      try {
        unlisten = await aiApi.listenAiStream((ev) => {
          if (settled || !acceptedIds.has(ev.requestId)) return;
          if (ev.kind === "delta") {
            accumulated += ev.text;
          } else if (ev.kind === "error") {
            fail(new Error(ev.text || "AI theme generation failed."));
          } else if (ev.kind === "done" || ev.done) {
            succeed(accumulated);
          }
        });

        if (settled) {
          unlisten?.();
          return;
        }

        const returnedId = await aiApi.aiRunPrompt({
          requestId: reqId,
          provider,
          systemPrompt: THEME_SYSTEM_PROMPT,
          prompt: `Create a HexoEditor theme based on this description:\n${trimmedPrompt}`,
          keepSession: false,
        });
        if (returnedId) {
          acceptedIds.add(returnedId);
        }
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  });
}
