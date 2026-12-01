import { create } from "zustand";

import { rankRecommendedModels } from "@/lib/ai/models";
import * as aiApi from "@/lib/tauri/aiApi";
import type {
  AiModelCatalogEntry,
  AiModelListResult,
  AiProviderConfig,
} from "@/types/ai";

export const EMPTY_MODEL_CATALOG_ENTRY: AiModelCatalogEntry = {
  loading: false,
  activeQueryId: null,
  models: [],
  defaultModelId: null,
  source: null,
  supportsManualInput: true,
  message: null,
  error: null,
  fetchedAt: null,
};

interface AiModelCatalogState {
  entries: Record<string, AiModelCatalogEntry>;
  fetchModels: (
    cacheKey: string,
    provider: AiProviderConfig,
    cwd?: string | null
  ) => Promise<AiModelListResult>;
  cancelQuery: (cacheKey: string) => Promise<boolean>;
  reset: () => void;
}

export function buildModelCatalogCacheKey(
  providerKey: string,
  provider: AiProviderConfig
): string {
  if (providerKey === "api") {
    const base = (provider.baseUrl ?? "").trim().replace(/\/+$/, "");
    return `api:${provider.mode}:${base}`;
  }
  return providerKey;
}

export const useAiModelCatalogStore = create<AiModelCatalogState>((set, get) => ({
  entries: {},

  fetchModels: async (cacheKey, provider, cwd) => {
    const prev = get().entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY;
    if (prev.activeQueryId) {
      void aiApi.aiCancelModelQuery(prev.activeQueryId).catch(() => {});
    }

    const queryId = `mq-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;

    set((state) => ({
      entries: {
        ...state.entries,
        [cacheKey]: {
          ...(state.entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY),
          loading: true,
          activeQueryId: queryId,
          error: null,
          message: null,
        },
      },
    }));

    try {
      const res = await aiApi.aiListModels(provider, cwd ?? null, queryId);
      const latest = get().entries[cacheKey];
      if (latest && latest.activeQueryId !== queryId) {
        return res;
      }

      if (res.cancelled) {
        set((state) => ({
          entries: {
            ...state.entries,
            [cacheKey]: {
              ...(state.entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY),
              loading: false,
              activeQueryId: null,
              message: res.message || "Model query cancelled",
              error: null,
            },
          },
        }));
        return res;
      }

      if (res.ok) {
        const ranked = rankRecommendedModels(res.models, {
          defaultModelId: res.defaultModelId ?? null,
          preferFreeForAdvisory: true,
        });
        set((state) => ({
          entries: {
            ...state.entries,
            [cacheKey]: {
              loading: false,
              activeQueryId: null,
              models: ranked,
              defaultModelId: res.defaultModelId ?? null,
              source: res.source,
              supportsManualInput: res.supportsManualInput ?? true,
              message: res.message,
              error: null,
              fetchedAt: Date.now(),
            },
          },
        }));
      } else {
        set((state) => ({
          entries: {
            ...state.entries,
            [cacheKey]: {
              ...(state.entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY),
              loading: false,
              activeQueryId: null,
              source: res.source,
              supportsManualInput: res.supportsManualInput ?? true,
              message: null,
              error: res.message || "Failed to query models",
            },
          },
        }));
      }
      return res;
    } catch (err) {
      const latest = get().entries[cacheKey];
      if (latest && latest.activeQueryId !== queryId) {
        return {
          ok: false,
          cancelled: true,
          provider: provider.mode,
          source: "error",
          defaultModelId: null,
          models: [],
          supportsManualInput: true,
          message: "Superseded model query",
          latencyMs: 0,
        };
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      set((state) => ({
        entries: {
          ...state.entries,
          [cacheKey]: {
            ...(state.entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY),
            loading: false,
            activeQueryId: null,
            message: null,
            error: errMsg,
          },
        },
      }));
      return {
        ok: false,
        cancelled: false,
        provider: provider.mode,
        source: "error",
        defaultModelId: null,
        models: [],
        supportsManualInput: true,
        message: errMsg,
        latencyMs: 0,
      };
    }
  },

  cancelQuery: async (cacheKey) => {
    const entry = get().entries[cacheKey];
    const queryId = entry?.activeQueryId ?? null;
    set((state) => ({
      entries: {
        ...state.entries,
        [cacheKey]: {
          ...(state.entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY),
          loading: false,
          activeQueryId: null,
          message: "Model query cancelled",
          error: null,
        },
      },
    }));
    if (!queryId) return false;
    try {
      return await aiApi.aiCancelModelQuery(queryId);
    } catch {
      return false;
    }
  },

  reset: () => set({ entries: {} }),
}));
