import { Download, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { Locale } from "@/types";

export interface AppUpdateBannerProps {
  locale: Locale;
  status: "ready" | "error";
  version: string;
  error: string | null;
  onInstall: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

export function AppUpdateBanner({
  locale,
  status,
  version,
  error,
  onInstall,
  onRetry,
  onDismiss,
}: AppUpdateBannerProps) {
  const isEn = locale === "en-US";
  const ready = status === "ready";

  return (
    <div
      role={ready ? "status" : "alert"}
      data-testid="app-update-banner"
      className="no-print fixed bottom-4 right-4 z-50 flex max-w-md items-center gap-3 rounded-lg border border-zinc-200/90 bg-white px-3.5 py-2.5 text-xs text-zinc-800 shadow-2xl"
    >
      {ready ? (
        <Download className="h-4 w-4 shrink-0 text-emerald-600" />
      ) : (
        <TriangleAlert className="h-4 w-4 shrink-0 text-amber-600" />
      )}
      <div className="min-w-0 flex-1">
        <div className="font-medium">
          {ready
            ? isEn
              ? `Version v${version} is ready`
              : `新版本 v${version} 已就绪`
            : isEn
              ? "Update failed"
              : "更新失败"}
        </div>
        <div className="truncate text-zinc-500">
          {ready
            ? isEn
              ? "Restart to finish the update."
              : "重启应用即可完成更新。"
            : error}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {ready ? (
          <Button size="sm" onClick={onInstall}>
            {isEn ? "Restart to Update" : "立即更新"}
          </Button>
        ) : (
          <Button size="sm" onClick={onRetry}>
            {isEn ? "Retry" : "重试"}
          </Button>
        )}
        {ready ? (
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            {isEn ? "Later" : "稍后"}
          </Button>
        ) : (
          <Button
            size="iconSm"
            variant="ghost"
            aria-label={isEn ? "Dismiss" : "关闭"}
            onClick={onDismiss}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
