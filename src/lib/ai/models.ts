import type { Locale } from "@/types";
import type {
  AcpModelDescriptor,
  ModelCostTier,
  ModelSelectionResolution,
  RankedAcpModel,
} from "@/types/ai";

const MODEL_TIER_ORDER: ModelCostTier[] = [
  "free",
  "fast_included",
  "standard",
  "advanced",
];

const MODEL_TIER_RANK: Record<ModelCostTier, number> = {
  free: 0,
  fast_included: 1,
  standard: 2,
  advanced: 3,
};

const FREE_MODEL_SUFFIX_PATTERN = /(?:-free|:free|\/free)$/i;
const LOCAL_INFERENCE_PREFIX_PATTERN = /^(?:ollama|omlx|lmstudio|local)\//i;
const LOCAL_INFERENCE_PROVIDERS = new Set(["ollama", "omlx", "lmstudio", "local"]);
const FAST_MODEL_TOKEN_PATTERN =
  /(?:^|[\s/_:.-])(?:flash|mini|haiku|low|fast|lite|nano)(?:$|[\s/_:.-])/i;
const ADVANCED_MODEL_TOKEN_PATTERN =
  /(?:^|[\s/_:.-])(?:xhigh|high|opus|max|thinking|orchestrator|ultra)(?:$|[\s/_:.-])/i;
const STANDARD_MODEL_TOKEN_PATTERN =
  /(?:^|[\s/_:.-])(?:medium|sonnet|standard|pro)(?:$|[\s/_:.-])/i;

function isLocalInferenceModel(desc: AcpModelDescriptor): boolean {
  const id = desc.id.trim();
  if (LOCAL_INFERENCE_PREFIX_PATTERN.test(id)) return true;
  if (typeof desc.provider === "string") {
    if (LOCAL_INFERENCE_PROVIDERS.has(desc.provider.trim().toLowerCase())) {
      return true;
    }
  }
  if (Array.isArray(desc.tags)) {
    if (
      desc.tags.some(
        (t) => typeof t === "string" && t.trim().toLowerCase() === "local"
      )
    ) {
      return true;
    }
  }
  return false;
}

function isFreeSuffixOrTagModel(desc: AcpModelDescriptor): boolean {
  const id = desc.id.trim();
  if (FREE_MODEL_SUFFIX_PATTERN.test(id)) return true;
  if (Array.isArray(desc.tags)) {
    if (
      desc.tags.some(
        (t) => typeof t === "string" && t.trim().toLowerCase() === "free"
      )
    ) {
      return true;
    }
  }
  return false;
}

function normalizeModelInput(
  model: AcpModelDescriptor | string
): AcpModelDescriptor {
  if (typeof model === "string") {
    return { id: model.trim() };
  }
  return {
    ...model,
    id: model.id.trim(),
    name: typeof model.name === "string" ? model.name.trim() || undefined : undefined,
    provider:
      typeof model.provider === "string"
        ? model.provider.trim() || undefined
        : undefined,
  };
}

/**
 * Classifies a model into the 4-tier Free-First taxonomy (`acp-integration v1.2.0`).
 * Never hardcodes volatile free-model allowlists.
 */
export function classifyModelTier(
  model: AcpModelDescriptor | string
): ModelCostTier {
  const desc = normalizeModelInput(model);
  if (desc.explicitTier) {
    return desc.explicitTier;
  }
  if (isFreeSuffixOrTagModel(desc) || isLocalInferenceModel(desc)) {
    return "free";
  }
  if (desc.isCliDefault === true || desc.isRecommended === true) {
    return "fast_included";
  }
  const probeText = desc.name ? `${desc.id} ${desc.name}` : desc.id;
  if (FAST_MODEL_TOKEN_PATTERN.test(probeText)) {
    return "fast_included";
  }
  if (ADVANCED_MODEL_TOKEN_PATTERN.test(probeText)) {
    return "advanced";
  }
  if (STANDARD_MODEL_TOKEN_PATTERN.test(probeText)) {
    return "standard";
  }
  return "standard";
}

export interface RankModelsOptions {
  defaultModelId?: string | null;
  recommendedModelIds?: readonly string[];
  preferFreeForAdvisory?: boolean;
}

export function rankRecommendedModels(
  models: ReadonlyArray<AcpModelDescriptor | string>,
  options: RankModelsOptions = {}
): RankedAcpModel[] {
  const defaultId =
    typeof options.defaultModelId === "string" &&
    options.defaultModelId.trim().length > 0
      ? options.defaultModelId.trim()
      : null;
  const recommendedSet = new Set(
    (options.recommendedModelIds ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  );
  const preferFreeForAdvisory = options.preferFreeForAdvisory ?? true;

  const seenIds = new Set<string>();
  const annotated: Array<{ item: RankedAcpModel; explicitRecommended: boolean }> =
    [];

  for (let i = 0; i < models.length; i++) {
    const desc = normalizeModelInput(models[i]);
    if (!desc.id || seenIds.has(desc.id)) continue;
    seenIds.add(desc.id);

    const isCliDefault =
      desc.isCliDefault === true || (defaultId !== null && desc.id === defaultId);
    const explicitRecommended =
      desc.isRecommended === true || recommendedSet.has(desc.id);
    const enriched: AcpModelDescriptor = {
      ...desc,
      isCliDefault,
      isRecommended: explicitRecommended,
    };

    const isLocal = isLocalInferenceModel(enriched);
    const tier = classifyModelTier(enriched);
    const isZeroCost = tier === "free";

    const badges: string[] = [];
    if (isLocal) badges.push("Local");
    if (isZeroCost) badges.push("Free");
    if (isCliDefault) badges.push("Default");
    if (explicitRecommended || (preferFreeForAdvisory && tier === "free")) {
      badges.push("Recommended");
    }
    if (tier === "fast_included" && !isCliDefault) {
      badges.push("Fast");
    }

    const item: RankedAcpModel = {
      id: desc.id,
      name: desc.name ?? null,
      provider: desc.provider ?? null,
      isCliDefault,
      isRecommended:
        explicitRecommended || (preferFreeForAdvisory && tier === "free"),
      displayName: desc.name && desc.name.length > 0 ? desc.name : desc.id,
      tier,
      badges: Array.from(new Set(badges)),
      isZeroCost,
      isLocal,
      originalIndex: i,
    };

    annotated.push({ item, explicitRecommended });
  }

  annotated.sort((a, b) => {
    const tierDiff = MODEL_TIER_RANK[a.item.tier] - MODEL_TIER_RANK[b.item.tier];
    if (tierDiff !== 0) return tierDiff;
    const defaultDiff =
      (b.item.isCliDefault ? 1 : 0) - (a.item.isCliDefault ? 1 : 0);
    if (defaultDiff !== 0) return defaultDiff;
    const recDiff =
      (b.explicitRecommended ? 1 : 0) - (a.explicitRecommended ? 1 : 0);
    if (recDiff !== 0) return recDiff;
    return a.item.originalIndex - b.item.originalIndex;
  });

  return annotated.map((entry) => entry.item);
}

export interface ResolveModelSelectionOptions {
  userSelectedModelId?: string | null;
  cliDefaultModelId?: string | null;
  preferFreeWhenUnset?: boolean;
  preferFreeForAdvisory?: boolean;
  requireUserModelInList?: boolean;
}

export function resolveEffectiveModelSelection(
  models: ReadonlyArray<AcpModelDescriptor | string>,
  opts: ResolveModelSelectionOptions = {}
): ModelSelectionResolution {
  const effectiveCliDefault =
    typeof opts.cliDefaultModelId === "string" &&
    opts.cliDefaultModelId.trim().length > 0
      ? opts.cliDefaultModelId.trim()
      : null;

  const rankedModels = rankRecommendedModels(models, {
    defaultModelId: effectiveCliDefault,
    preferFreeForAdvisory:
      opts.preferFreeForAdvisory ?? opts.preferFreeWhenUnset ?? true,
  });

  const userSelected =
    typeof opts.userSelectedModelId === "string" &&
    opts.userSelectedModelId.trim().length > 0
      ? opts.userSelectedModelId.trim()
      : null;

  if (userSelected !== null) {
    const matched = rankedModels.find((m) => m.id === userSelected);
    if (matched || opts.requireUserModelInList !== true) {
      return {
        effectiveModelId: userSelected,
        source: "user_selected",
        tier: matched ? matched.tier : classifyModelTier({ id: userSelected }),
        isUnlistedUserSelection: !matched,
        rankedModels,
      };
    }
  }

  if (opts.preferFreeWhenUnset === true) {
    const topFree = rankedModels.find((m) => m.tier === "free");
    if (topFree) {
      return {
        effectiveModelId: topFree.id,
        source: "recommended_free",
        tier: "free",
        isUnlistedUserSelection: false,
        rankedModels,
      };
    }
  }

  const cliFallbackId =
    effectiveCliDefault ??
    rankedModels.find((m) => m.isCliDefault)?.id ??
    null;

  if (cliFallbackId !== null) {
    const matched = rankedModels.find((m) => m.id === cliFallbackId);
    return {
      effectiveModelId: cliFallbackId,
      source: "cli_default",
      tier: matched
        ? matched.tier
        : classifyModelTier({ id: cliFallbackId, isCliDefault: true }),
      isUnlistedUserSelection: false,
      rankedModels,
    };
  }

  return {
    effectiveModelId: null,
    source: "follow_cli_default",
    tier: null,
    isUnlistedUserSelection: false,
    rankedModels,
  };
}

export interface ModelTierGroup {
  tier: ModelCostTier;
  label: string;
  models: RankedAcpModel[];
}

export function getModelTierGroupLabel(
  tier: ModelCostTier,
  locale: Locale
): string {
  const isEn = locale === "en-US";
  switch (tier) {
    case "free":
      return isEn ? "Free / Local Recommended" : "免费 / 本地零成本推荐";
    case "fast_included":
      return isEn ? "Fast Lightweight / Default" : "快速轻量 / 默认";
    case "standard":
      return isEn ? "Standard Workhorse" : "标准主力";
    case "advanced":
      return isEn ? "Deep Reasoning / Flagship" : "深度推理 / 旗舰";
  }
}

export function groupRankedModelsByTier(
  models: RankedAcpModel[],
  locale: Locale
): ModelTierGroup[] {
  const buckets = new Map<ModelCostTier, RankedAcpModel[]>();
  for (const tier of MODEL_TIER_ORDER) {
    buckets.set(tier, []);
  }
  for (const model of models) {
    const tier = buckets.has(model.tier) ? model.tier : "standard";
    buckets.get(tier)!.push(model);
  }
  return MODEL_TIER_ORDER.map((tier) => ({
    tier,
    label: getModelTierGroupLabel(tier, locale),
    models: buckets.get(tier)!,
  })).filter((g) => g.models.length > 0);
}

export function formatModelOptionLabel(
  model: RankedAcpModel,
  locale: Locale
): string {
  const isEn = locale === "en-US";
  const base =
    model.displayName && model.displayName !== model.id
      ? `${model.displayName} (${model.id})`
      : model.id;

  const tags: string[] = [];
  if (model.isLocal) tags.push(isEn ? "Local" : "本地");
  if (model.isZeroCost) tags.push(isEn ? "Free" : "免费");
  if (model.isCliDefault) tags.push(isEn ? "Default" : "默认");
  else if (model.tier === "fast_included") tags.push(isEn ? "Fast" : "快速");

  return tags.length > 0 ? `${base} [${tags.join(" · ")}]` : base;
}
