export interface DiscoveredAgent {
  id: string;
  label: string;
  executable: string;
  args: string[];
  protocol: "acp" | "cli" | string;
  version?: string | null;
}

export interface AcpAgentInfo {
  name: string;
  version?: string | null;
  title?: string | null;
}

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpProbeResult {
  ok: boolean;
  protocolVersion?: number | null;
  agentInfo?: AcpAgentInfo | null;
  agentCapabilities: Record<string, unknown>;
  authMethods: AcpAuthMethod[];
  message: string;
  latencyMs: number;
}

export interface SiteMarkdownConfig {
  breaks?: boolean | null;
  mathEnabled: boolean;
  mermaidEnabled: boolean;
}

export interface ActiveDocContext {
  relativePath: string;
  localImages: string[];
}

export interface SiteContextSnapshot {
  engine: "hexo" | "hugo" | "unknown" | string;
  siteTitle: string;
  language: string;
  permalink: string;
  postAssetFolder: boolean;
  theme?: string | null;
  markdownConfig: SiteMarkdownConfig;
  enabledThemeTags: string[];
  existingCategories: string[];
  existingTags: string[];
  activeDoc?: ActiveDocContext | null;
}

export type AiApiPreset = "openai_compatible" | "anthropic" | "ollama";

export type AiProviderMode =
  | "acp"
  | "cli"
  | "openai_compatible"
  | "anthropic"
  | "ollama";

export interface AiProviderConfig {
  mode: AiProviderMode | string;
  executable?: string | null;
  args: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
  model?: string | null;
}

export interface CustomAcpProfile {
  id: string;
  name: string;
  protocol: "acp" | "cli";
  executable: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  accountLabel?: string;
  baseAgentId?: string;
  enabled: boolean;
}

export interface AiRunRequest {
  requestId?: string;
  provider: AiProviderConfig;
  systemPrompt?: string | null;
  prompt: string;
  cwd?: string | null;
  sessionKey?: string | null;
  keepSession?: boolean;
}

export interface SitePromptTemplate {
  id: string;
  title: string;
  description?: string | null;
  scope?: string | null;
  body: string;
  filePath: string;
}

export interface AcpRegistryEntry {
  id: string;
  name: string;
  version?: string | null;
  description: string;
  executable: string;
  args: string[];
  protocol: "acp" | "cli" | string;
  homepage?: string | null;
  installHint?: string | null;
}

export interface AcpRegistryResult {
  source: "remote" | "builtin" | string;
  fetchedAt?: string | null;
  agents: AcpRegistryEntry[];
  message?: string | null;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind?: string | null;
}

export interface AcpPermissionRequestEvent {
  permissionId: string;
  requestId: string;
  toolTitle: string;
  kind?: string | null;
  options: AcpPermissionOption[];
}

export interface AiConversationTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  action?: AiPromptAction;
  label?: string;
}

export interface AiStreamEvent {
  requestId: string;
  kind: "delta" | "thought" | "status" | "done" | "error" | string;
  text: string;
  done: boolean;
}

export interface AiConnectionResult {
  ok: boolean;
  provider: string;
  message: string;
  latencyMs: number;
}

export type ModelCostTier = "free" | "fast_included" | "standard" | "advanced";

export interface AcpModelDescriptor {
  id: string;
  name?: string | null;
  provider?: string | null;
  isCliDefault?: boolean;
  isRecommended?: boolean;
  explicitTier?: ModelCostTier | null;
  tags?: string[];
}

export interface RankedAcpModel {
  id: string;
  name?: string | null;
  provider?: string | null;
  isCliDefault: boolean;
  isRecommended: boolean;
  displayName: string;
  tier: ModelCostTier;
  badges: string[];
  isZeroCost: boolean;
  isLocal: boolean;
  originalIndex: number;
}

export interface ModelSelectionResolution {
  effectiveModelId: string | null;
  source:
    | "user_selected"
    | "recommended_free"
    | "cli_default"
    | "follow_cli_default";
  tier: ModelCostTier | null;
  isUnlistedUserSelection: boolean;
  rankedModels: RankedAcpModel[];
}

export interface AiModelListResult {
  ok: boolean;
  cancelled: boolean;
  provider: string;
  source: string;
  defaultModelId?: string | null;
  models: RankedAcpModel[];
  supportsManualInput: boolean;
  message: string;
  latencyMs: number;
}

export interface AiModelCatalogEntry {
  loading: boolean;
  activeQueryId: string | null;
  models: RankedAcpModel[];
  defaultModelId: string | null;
  source: string | null;
  supportsManualInput: boolean;
  message: string | null;
  error: string | null;
  fetchedAt: number | null;
}

export interface AiSettings {
  /** `"api"`, `"agent:<id>"`, or `"profile:<profileId>"` */
  selectedProviderKey: string;
  apiPreset: AiApiPreset;
  baseUrl: string;
  apiKey: string;
  model: string;
  customAcpProfiles?: CustomAcpProfile[];
  /** Explicit persisted model ID per ACP/CLI provider key (`agent:*` / `profile:*`). Empty/missing = Follow CLI Default. */
  providerModels?: Record<string, string>;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  selectedProviderKey: "api",
  apiPreset: "openai_compatible",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  customAcpProfiles: [],
  providerModels: {},
};

export type AiPromptAction =
  | "frontmatter_complete"
  | "polish"
  | "translate"
  | "theme_format"
  | "image_caption"
  | "diagnose_terminal"
  | "custom";

export interface SuggestedFrontMatter {
  title?: string;
  description?: string;
  categories?: string[];
  tags?: string[];
  summaryExcerpt?: string;
}
