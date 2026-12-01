import {
  Check,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Square,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  formatModelOptionLabel,
  groupRankedModelsByTier,
  resolveEffectiveModelSelection,
} from "@/lib/ai/models";
import { isTauriRuntime } from "@/lib/tauri/api";
import { cn } from "@/lib/utils";
import {
  buildModelCatalogCacheKey,
  EMPTY_MODEL_CATALOG_ENTRY,
  useAiModelCatalogStore,
} from "@/stores/useAiModelCatalogStore";
import type { Locale } from "@/types";
import type { AiProviderConfig } from "@/types/ai";

export interface ModelSelectorBarProps {
  locale: Locale;
  providerKey: string;
  providerConfig: AiProviderConfig;
  selectedModel: string;
  onSelectModel: (modelId: string) => void;
  cwd?: string | null;
  compact?: boolean;
  /** When true, silently probes ACP/CLI models once in Tauri runtime if cache is empty. */
  autoProbe?: boolean;
  /** Optional suffix for data-testid disambiguation when multiple bars render together. */
  testIdPrefix?: string;
}

export function ModelSelectorBar({
  locale,
  providerKey,
  providerConfig,
  selectedModel,
  onSelectModel,
  cwd = null,
  compact = false,
  autoProbe = false,
  testIdPrefix = "ai-model",
}: ModelSelectorBarProps) {
  const isEn = locale === "en-US";
  const isApiMode = providerKey === "api";
  const cacheKey = useMemo(
    () => buildModelCatalogCacheKey(providerKey, providerConfig),
    [providerKey, providerConfig]
  );

  const entry = useAiModelCatalogStore(
    (s) => s.entries[cacheKey] ?? EMPTY_MODEL_CATALOG_ENTRY
  );
  const fetchModels = useAiModelCatalogStore((s) => s.fetchModels);
  const cancelQuery = useAiModelCatalogStore((s) => s.cancelQuery);

  const [manualOpen, setManualOpen] = useState(false);
  const [manualDraft, setManualDraft] = useState(selectedModel);
  const autoProbedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setManualDraft(selectedModel);
  }, [selectedModel, providerKey]);

  // Silent background probe for ACP/CLI agents in Tauri runtime (never overwrites userSelectedModelId)
  useEffect(() => {
    if (!autoProbe || isApiMode || !isTauriRuntime()) return;
    if (entry.fetchedAt !== null || entry.loading) return;
    if (autoProbedKeysRef.current.has(cacheKey)) return;
    autoProbedKeysRef.current.add(cacheKey);
    void fetchModels(cacheKey, providerConfig, cwd);
  }, [
    autoProbe,
    cacheKey,
    cwd,
    entry.fetchedAt,
    entry.loading,
    fetchModels,
    isApiMode,
    providerConfig,
  ]);

  const trimmedSelected = selectedModel.trim();
  const resolution = useMemo(
    () =>
      resolveEffectiveModelSelection(entry.models, {
        userSelectedModelId: trimmedSelected || null,
        cliDefaultModelId: entry.defaultModelId,
        preferFreeWhenUnset: false,
        preferFreeForAdvisory: true,
      }),
    [entry.models, entry.defaultModelId, trimmedSelected]
  );

  const tierGroups = useMemo(
    () => groupRankedModelsByTier(resolution.rankedModels, locale),
    [resolution.rankedModels, locale]
  );

  const followDefaultLabel = useMemo(() => {
    if (isApiMode) {
      return isEn ? "Select queried model..." : "选择已查询模型...";
    }
    if (entry.defaultModelId) {
      return isEn
        ? `Follow CLI Default (${entry.defaultModelId})`
        : `跟随 CLI 默认 (${entry.defaultModelId})`;
    }
    return isEn ? "Follow CLI Default" : "跟随 CLI 默认";
  }, [entry.defaultModelId, isApiMode, isEn]);

  const handleQuery = () => {
    void fetchModels(cacheKey, providerConfig, cwd);
  };

  const handleCancel = () => {
    void cancelQuery(cacheKey);
  };

  const handleCommitManual = () => {
    onSelectModel(manualDraft.trim());
    setManualOpen(false);
  };

  const hasModels = resolution.rankedModels.length > 0;
  const selectValue =
    isApiMode && !trimmedSelected ? "" : trimmedSelected;

  return (
    <div
      data-testid={`${testIdPrefix}-bar`}
      className={cn("space-y-1", compact ? "text-[11px]" : "text-xs")}
    >
      <div className="flex items-center gap-1.5">
        {manualOpen ? (
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <input
              type="text"
              data-testid={`${testIdPrefix}-manual-input`}
              value={manualDraft}
              onChange={(e) => setManualDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleCommitManual();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setManualDraft(selectedModel);
                  setManualOpen(false);
                }
              }}
              placeholder={
                isEn
                  ? "Enter model ID (empty = CLI default)"
                  : "输入模型 ID（留空则跟随默认）"
              }
              className="h-7 min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 font-mono text-[11px] text-zinc-800 focus:border-zinc-500 focus:outline-none"
            />
            <Button
              type="button"
              variant="default"
              size="iconSm"
              data-testid={`${testIdPrefix}-manual-save`}
              title={isEn ? "Apply model" : "应用模型"}
              aria-label={isEn ? "Apply model" : "应用模型"}
              onClick={handleCommitManual}
            >
              <Check className="h-3 w-3" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="iconSm"
              title={isEn ? "Cancel" : "取消"}
              aria-label={isEn ? "Cancel" : "取消"}
              onClick={() => {
                setManualDraft(selectedModel);
                setManualOpen(false);
              }}
            >
              <X className="h-3 w-3" />
            </Button>
          </div>
        ) : (
          <select
            aria-label={isEn ? "AI Model" : "选择模型"}
            data-testid={`${testIdPrefix}-select`}
            value={selectValue}
            onChange={(e) => onSelectModel(e.target.value)}
            className={cn(
              "min-w-0 flex-1 rounded-md border border-zinc-200 bg-white px-2 text-zinc-800 focus:border-zinc-400 focus:outline-none",
              compact ? "h-7 text-[11px]" : "h-7 text-xs"
            )}
          >
            <option value="">{followDefaultLabel}</option>
            {resolution.isUnlistedUserSelection && trimmedSelected && (
              <option value={trimmedSelected}>
                {isEn
                  ? `Saved: ${trimmedSelected}`
                  : `已选: ${trimmedSelected}`}
              </option>
            )}
            {tierGroups.map((group) => (
              <optgroup key={group.tier} label={group.label}>
                {group.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatModelOptionLabel(m, locale)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}

        {!isApiMode && !manualOpen && entry.supportsManualInput && (
          <Button
            type="button"
            variant="ghost"
            size="iconSm"
            data-testid={`${testIdPrefix}-manual-toggle`}
            title={isEn ? "Manual model ID" : "手动输入模型 ID"}
            aria-label={isEn ? "Manual model ID" : "手动输入模型 ID"}
            onClick={() => {
              setManualDraft(selectedModel);
              setManualOpen(true);
            }}
            className="h-7 w-7 shrink-0 text-zinc-500 hover:text-zinc-900"
          >
            <Pencil className="h-3 w-3" />
          </Button>
        )}

        {entry.loading ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid={`${testIdPrefix}-cancel-query-btn`}
            onClick={handleCancel}
            className="h-7 shrink-0 gap-1 border-red-200 bg-red-50/70 px-2 text-[11px] text-red-700 hover:bg-red-100 hover:text-red-800"
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            <Square className="h-2.5 w-2.5 fill-current" />
            <span>{isEn ? "Cancel" : "取消查询"}</span>
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid={`${testIdPrefix}-query-btn`}
            onClick={handleQuery}
            title={
              hasModels
                ? isEn
                  ? "Refresh available models"
                  : "重新查询可用模型"
                : isEn
                  ? "Query available models"
                  : "查询可用模型"
            }
            className="h-7 shrink-0 gap-1 px-2 text-[11px]"
          >
            {hasModels ? (
              <RefreshCw className="h-3 w-3 text-zinc-500" />
            ) : (
              <Search className="h-3 w-3 text-zinc-500" />
            )}
            <span>
              {hasModels
                ? isEn
                  ? "Refresh"
                  : "刷新模型"
                : isEn
                  ? "Query Models"
                  : "查询模型"}
            </span>
          </Button>
        )}
      </div>

      {(entry.error || entry.message) && (
        <div
          data-testid={`${testIdPrefix}-status`}
          className={cn(
            "truncate text-[10.5px]",
            entry.error ? "text-red-600" : "text-zinc-400"
          )}
          title={entry.error || entry.message || undefined}
        >
          {entry.error
            ? entry.error
            : hasModels
              ? isEn
                ? `${resolution.rankedModels.length} models · ${entry.message}`
                : `已加载 ${resolution.rankedModels.length} 个模型（免费/本地优先）`
              : entry.message}
        </div>
      )}
    </div>
  );
}
