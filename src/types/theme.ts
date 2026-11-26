import type { CodeHighlightTheme } from "./settings";

export type AppThemeMode = "light" | "dark";

export interface AppThemeTokens {
  bgApp: string;
  bgSidebar: string;
  bgEditor: string;
  bgElevated: string;
  bgMuted: string;
  bgHover: string;
  borderSubtle: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentFg: string;
  link: string;
  codeBg: string;
  inlineCodeText: string;
  terminalBg: string;
  selection: string;
}

export interface AppThemePreset {
  id: string;
  name: string;
  nameEn: string;
  description?: string;
  descriptionEn?: string;
  mode: AppThemeMode;
  recommendedCodeTheme: CodeHighlightTheme;
  tokens: AppThemeTokens;
}

export interface CustomAppTheme extends AppThemePreset {
  source: "ai" | "imported" | "custom";
  createdAt: number;
  prompt?: string;
}
