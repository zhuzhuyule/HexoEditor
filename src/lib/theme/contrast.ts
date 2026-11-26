import type { AppThemeMode, AppThemeTokens } from "@/types/theme";

const FALLBACK_LIGHT_TOKENS: AppThemeTokens = {
  bgApp: "#ffffff",
  bgSidebar: "#fafafb",
  bgEditor: "#f8f8f9",
  bgElevated: "#ffffff",
  bgMuted: "#f4f4f5",
  bgHover: "#ececef",
  borderSubtle: "#e4e4e7",
  borderStrong: "#d4d4d8",
  textPrimary: "#18181b",
  textSecondary: "#52525b",
  textMuted: "#71717a",
  accent: "#18181b",
  accentFg: "#ffffff",
  link: "#2563eb",
  codeBg: "#f4f4f5",
  inlineCodeText: "#b91c1c",
  terminalBg: "#fafafb",
  selection: "#dbeafe",
};

const FALLBACK_DARK_TOKENS: AppThemeTokens = {
  bgApp: "#22272e",
  bgSidebar: "#1c2128",
  bgEditor: "#22272e",
  bgElevated: "#2d333b",
  bgMuted: "#2d333b",
  bgHover: "#373e47",
  borderSubtle: "#373e47",
  borderStrong: "#444c56",
  textPrimary: "#cdd9e5",
  textSecondary: "#909dab",
  textMuted: "#768390",
  accent: "#539bf5",
  accentFg: "#ffffff",
  link: "#539bf5",
  codeBg: "#2d333b",
  inlineCodeText: "#f47067",
  terminalBg: "#1c2128",
  selection: "#2f4869",
};

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function toHexByte(n: number): string {
  return clampByte(n).toString(16).padStart(2, "0");
}

export function rgbToHex(rgb: RgbColor): string {
  return `#${toHexByte(rgb.r)}${toHexByte(rgb.g)}${toHexByte(rgb.b)}`;
}

/**
 * Normalize a hex (or rgb/rgba) color string into lowercase 6-digit `#rrggbb`.
 * Returns `null` for malformed inputs.
 */
export function normalizeHexColor(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const rgbMatch = trimmed.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r <= 255 && g <= 255 && b <= 255) {
      return rgbToHex({ r, g, b });
    }
    return null;
  }

  const raw = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{3}$/.test(raw) || /^[0-9a-fA-F]{4}$/.test(raw)) {
    const [r, g, b] = raw;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw) || /^[0-9a-fA-F]{8}$/.test(raw)) {
    return `#${raw.slice(0, 6).toLowerCase()}`;
  }

  return null;
}

export function hexToRgb(hex: string): RgbColor | null {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return null;
  const raw = normalized.slice(1);
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  };
}

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * WCAG 2.1 relative luminance in `[0, 1]`. Returns `0` for malformed inputs.
 */
export function relativeLuminance(color: string): number {
  const rgb = hexToRgb(color);
  if (!rgb) return 0;
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

/**
 * WCAG 2.1 contrast ratio in `[1, 21]`. Returns `1` for malformed inputs.
 */
export function contrastRatio(fg: string, bg: string): number {
  if (!normalizeHexColor(fg) || !normalizeHexColor(bg)) return 1;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(from: RgbColor, to: RgbColor, t: number): RgbColor {
  return {
    r: clampByte(from.r + (to.r - from.r) * t),
    g: clampByte(from.g + (to.g - from.g) * t),
    b: clampByte(from.b + (to.b - from.b) * t),
  };
}

function minContrastAgainst(fg: string, backgrounds: string[]): number {
  let min = Infinity;
  for (const bg of backgrounds) {
    min = Math.min(min, contrastRatio(fg, bg));
  }
  return Number.isFinite(min) ? min : 1;
}

function adjustColorForContrast(
  fgHex: string,
  backgrounds: string[],
  minRatio: number
): string {
  const normalizedFg = normalizeHexColor(fgHex);
  if (!normalizedFg) return "#000000";
  if (minContrastAgainst(normalizedFg, backgrounds) >= minRatio) {
    return normalizedFg;
  }

  const fgRgb = hexToRgb(normalizedFg)!;
  const avgBgLum =
    backgrounds.reduce((sum, bg) => sum + relativeLuminance(bg), 0) /
    Math.max(1, backgrounds.length);

  // Choose target pole based on actual background luminance so even inverted inputs succeed
  const poleHex = avgBgLum > 0.35 ? "#000000" : "#ffffff";
  const poleRgb = hexToRgb(poleHex)!;

  if (minContrastAgainst(poleHex, backgrounds) < minRatio) {
    // Fallback to whichever pure pole maximizes contrast
    const blackMin = minContrastAgainst("#000000", backgrounds);
    const whiteMin = minContrastAgainst("#ffffff", backgrounds);
    return blackMin >= whiteMin ? "#000000" : "#ffffff";
  }

  let lo = 0;
  let hi = 1;
  let best = poleHex;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const candidate = rgbToHex(mixRgb(fgRgb, poleRgb, mid));
    if (minContrastAgainst(candidate, backgrounds) >= minRatio) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return best;
}

export function ensureAccessibleThemeTokens(
  rawTokens: Partial<AppThemeTokens> | Record<string, unknown> | null | undefined,
  mode: AppThemeMode
): AppThemeTokens {
  const fallback = mode === "dark" ? FALLBACK_DARK_TOKENS : FALLBACK_LIGHT_TOKENS;
  const source =
    rawTokens && typeof rawTokens === "object"
      ? (rawTokens as Record<string, unknown>)
      : {};

  const pick = (key: keyof AppThemeTokens): string =>
    normalizeHexColor(source[key]) ?? fallback[key];

  const bgApp = pick("bgApp");
  const bgSidebar = pick("bgSidebar");
  const bgEditor = pick("bgEditor");
  const bgElevated = pick("bgElevated");
  const bgMuted = pick("bgMuted");
  const bgHover = pick("bgHover");
  const borderSubtle = pick("borderSubtle");
  const borderStrong = pick("borderStrong");
  const accent = pick("accent");
  const codeBg = pick("codeBg");
  const terminalBg = pick("terminalBg");
  const selection = pick("selection");

  const surfaceBgs = [bgEditor, bgApp];
  const textPrimary = adjustColorForContrast(
    pick("textPrimary"),
    [bgEditor, bgApp, bgElevated],
    4.5
  );
  const textSecondary = adjustColorForContrast(
    pick("textSecondary"),
    surfaceBgs,
    3.2
  );
  const textMuted = adjustColorForContrast(pick("textMuted"), surfaceBgs, 2.5);
  const link = adjustColorForContrast(pick("link"), surfaceBgs, 3.2);
  const inlineCodeText = adjustColorForContrast(
    pick("inlineCodeText"),
    [codeBg],
    4.0
  );

  let accentFg = pick("accentFg");
  if (contrastRatio(accentFg, accent) < 4.5) {
    const whiteRatio = contrastRatio("#ffffff", accent);
    const darkRatio = contrastRatio("#18181b", accent);
    const preferred = whiteRatio >= darkRatio ? "#ffffff" : "#18181b";
    accentFg =
      contrastRatio(preferred, accent) >= 4.5
        ? preferred
        : adjustColorForContrast(preferred, [accent], 4.5);
  }

  return {
    bgApp,
    bgSidebar,
    bgEditor,
    bgElevated,
    bgMuted,
    bgHover,
    borderSubtle,
    borderStrong,
    textPrimary,
    textSecondary,
    textMuted,
    accent,
    accentFg,
    link,
    codeBg,
    inlineCodeText,
    terminalBg,
    selection,
  };
}
