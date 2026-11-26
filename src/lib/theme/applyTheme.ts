import type { CodeHighlightTheme } from "@/types/settings";
import type {
  AppThemeMode,
  AppThemePreset,
  AppThemeTokens,
  CustomAppTheme,
} from "@/types/theme";

import {
  ensureAccessibleThemeTokens,
  normalizeHexColor,
  relativeLuminance,
} from "./contrast";
import { BUILTIN_APP_THEMES, DEFAULT_APP_THEME_ID } from "./presets";

export const THEME_TOKEN_CSS_VAR_MAP: Record<keyof AppThemeTokens, string> = {
  bgApp: "--he-bg-app",
  bgSidebar: "--he-bg-sidebar",
  bgEditor: "--he-bg-editor",
  bgElevated: "--he-bg-elevated",
  bgMuted: "--he-bg-muted",
  bgHover: "--he-bg-hover",
  borderSubtle: "--he-border-subtle",
  borderStrong: "--he-border-strong",
  textPrimary: "--he-text-primary",
  textSecondary: "--he-text-secondary",
  textMuted: "--he-text-muted",
  accent: "--he-accent",
  accentFg: "--he-accent-fg",
  link: "--he-link",
  codeBg: "--he-code-bg",
  inlineCodeText: "--he-inline-code-text",
  terminalBg: "--he-terminal-bg",
  selection: "--he-selection",
};

const VALID_CODE_THEMES = new Set<CodeHighlightTheme>([
  "github-light",
  "atom-one-light",
  "github-dark",
  "atom-one-dark",
]);

export function sanitizeCodeTheme(
  value: unknown,
  mode: AppThemeMode
): CodeHighlightTheme {
  if (typeof value === "string" && VALID_CODE_THEMES.has(value as CodeHighlightTheme)) {
    return value as CodeHighlightTheme;
  }
  return mode === "dark" ? "github-dark" : "github-light";
}

export function inferThemeModeFromTokens(
  rawTokens: Record<string, unknown>,
  explicitMode?: unknown
): AppThemeMode {
  if (explicitMode === "light" || explicitMode === "dark") {
    return explicitMode;
  }
  const probe =
    normalizeHexColor(rawTokens.bgEditor) ??
    normalizeHexColor(rawTokens.bgApp) ??
    normalizeHexColor(rawTokens.bgSidebar);
  if (probe) {
    return relativeLuminance(probe) >= 0.42 ? "light" : "dark";
  }
  return "light";
}

export function resolveAppTheme(
  appThemeId?: string | null,
  customThemes?: readonly CustomAppTheme[] | null
): AppThemePreset {
  const id = typeof appThemeId === "string" ? appThemeId.trim() : "";
  if (id) {
    const builtin = BUILTIN_APP_THEMES.find((t) => t.id === id);
    if (builtin) return builtin;
    if (Array.isArray(customThemes)) {
      const custom = customThemes.find((t) => t.id === id);
      if (custom) return custom;
    }
  }
  return (
    BUILTIN_APP_THEMES.find((t) => t.id === DEFAULT_APP_THEME_ID) ??
    BUILTIN_APP_THEMES[0]
  );
}

export function applyAppTheme(theme: AppThemePreset): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.appTheme = theme.id;
  root.dataset.themeMode = theme.mode;
  root.style.colorScheme = theme.mode;

  const entries = Object.entries(THEME_TOKEN_CSS_VAR_MAP) as Array<
    [keyof AppThemeTokens, string]
  >;
  for (const [tokenKey, cssVar] of entries) {
    root.style.setProperty(cssVar, theme.tokens[tokenKey]);
  }
}

export function exportThemeToJson(theme: AppThemePreset): string {
  return JSON.stringify(
    {
      id: theme.id,
      name: theme.name,
      nameEn: theme.nameEn,
      ...(theme.description ? { description: theme.description } : {}),
      ...(theme.descriptionEn ? { descriptionEn: theme.descriptionEn } : {}),
      mode: theme.mode,
      recommendedCodeTheme: theme.recommendedCodeTheme,
      tokens: theme.tokens,
    },
    null,
    2
  );
}

function slugifyThemeId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || `theme-${Date.now().toString(36)}`;
}

export function sanitizeCustomThemeRecord(raw: unknown): CustomAppTheme | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawTokens = obj.tokens;
  if (!rawTokens || typeof rawTokens !== "object" || Array.isArray(rawTokens)) {
    return null;
  }

  const tokenRecord = rawTokens as Record<string, unknown>;
  const mode = inferThemeModeFromTokens(tokenRecord, obj.mode);
  const tokens = ensureAccessibleThemeTokens(tokenRecord, mode);

  const rawId = typeof obj.id === "string" ? obj.id.trim() : "";
  const id = rawId ? slugifyThemeId(rawId) : `custom-${Date.now().toString(36)}`;
  const builtinIds = new Set(BUILTIN_APP_THEMES.map((t) => t.id));
  const safeId = builtinIds.has(id) ? `${id}-custom` : id;

  const name =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim().slice(0, 48)
      : "自定义主题";
  const nameEn =
    typeof obj.nameEn === "string" && obj.nameEn.trim()
      ? obj.nameEn.trim().slice(0, 48)
      : name;

  const source: CustomAppTheme["source"] =
    obj.source === "ai" || obj.source === "imported" || obj.source === "custom"
      ? obj.source
      : "custom";

  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
      ? obj.createdAt
      : Date.now();

  return {
    id: safeId,
    name,
    nameEn,
    ...(typeof obj.description === "string" && obj.description.trim()
      ? { description: obj.description.trim().slice(0, 120) }
      : {}),
    ...(typeof obj.descriptionEn === "string" && obj.descriptionEn.trim()
      ? { descriptionEn: obj.descriptionEn.trim().slice(0, 120) }
      : {}),
    mode,
    recommendedCodeTheme: sanitizeCodeTheme(obj.recommendedCodeTheme, mode),
    tokens,
    source,
    createdAt,
    ...(typeof obj.prompt === "string" && obj.prompt.trim()
      ? { prompt: obj.prompt.trim().slice(0, 200) }
      : {}),
  };
}

export function parseImportedThemeJson(rawJson: string): CustomAppTheme {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    throw new Error("Theme JSON is empty.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("Invalid JSON syntax.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Theme JSON must be an object.");
  }

  const obj = parsed as Record<string, unknown>;
  const rawTokens = obj.tokens;
  if (!rawTokens || typeof rawTokens !== "object" || Array.isArray(rawTokens)) {
    throw new Error('Theme JSON must contain a "tokens" object.');
  }

  const tokenRecord = rawTokens as Record<string, unknown>;
  const tokenKeys = Object.keys(THEME_TOKEN_CSS_VAR_MAP) as Array<
    keyof AppThemeTokens
  >;

  let validColorCount = 0;
  for (const key of tokenKeys) {
    const val = tokenRecord[key];
    if (val !== undefined && val !== null) {
      if (normalizeHexColor(val) === null) {
        throw new Error(`Invalid hex color for token "${key}".`);
      }
      validColorCount += 1;
    }
  }

  if (validColorCount < 3) {
    throw new Error(
      "Theme tokens must define at least 3 valid hex color values (e.g. bgApp, bgEditor, textPrimary)."
    );
  }

  const mode = inferThemeModeFromTokens(tokenRecord, obj.mode);
  const tokens = ensureAccessibleThemeTokens(tokenRecord, mode);

  const rawName =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim().slice(0, 48)
      : typeof obj.nameEn === "string" && obj.nameEn.trim()
        ? obj.nameEn.trim().slice(0, 48)
        : "Imported Theme";
  const rawNameEn =
    typeof obj.nameEn === "string" && obj.nameEn.trim()
      ? obj.nameEn.trim().slice(0, 48)
      : rawName;

  const builtinIds = new Set(BUILTIN_APP_THEMES.map((t) => t.id));
  const candidateId =
    typeof obj.id === "string" && obj.id.trim()
      ? slugifyThemeId(obj.id.trim())
      : `imported-${slugifyThemeId(rawNameEn)}-${Date.now().toString(36)}`;
  const id = builtinIds.has(candidateId)
    ? `${candidateId}-imported-${Date.now().toString(36)}`
    : candidateId;

  return {
    id,
    name: rawName,
    nameEn: rawNameEn,
    ...(typeof obj.description === "string" && obj.description.trim()
      ? { description: obj.description.trim().slice(0, 120) }
      : {}),
    ...(typeof obj.descriptionEn === "string" && obj.descriptionEn.trim()
      ? { descriptionEn: obj.descriptionEn.trim().slice(0, 120) }
      : {}),
    mode,
    recommendedCodeTheme: sanitizeCodeTheme(obj.recommendedCodeTheme, mode),
    tokens,
    source: "imported",
    createdAt: Date.now(),
  };
}
