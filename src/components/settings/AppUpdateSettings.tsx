import { Button } from "@/components/ui/button";
import type { Locale } from "@/types";
import type {
  UpdateProgress,
  UpdaterStatus,
} from "@/stores/useUpdaterStore";

export interface AppUpdateSettingsProps {
  locale: Locale;
  appVersion: string;
  status: UpdaterStatus;
  version: string | null;
  progress: UpdateProgress;
  error: string | null;
  onCheck: () => void;
  onRetry: () => void;
  onInstall: () => void;
}

const BYTES_PER_MB = 1024 * 1024;

export function AppUpdateSettings({
  locale,
  appVersion,
  status,
  version,
  progress,
  error,
  onCheck,
  onRetry,
  onInstall,
}: AppUpdateSettingsProps) {
  const isEn = locale === "en-US";
  const percent = progress.total
    ? Math.min(
        100,
        Math.floor((progress.downloaded / progress.total) * 100)
      )
    : null;

  let summary: string;
  if (status === "checking") {
    summary = isEn ? "Checking for updates…" : "正在检查更新…";
  } else if (status === "downloading") {
    const size =
      percent == null
        ? `${(progress.downloaded / BYTES_PER_MB).toFixed(1)} MB`
        : `${percent}%`;
    summary = isEn
      ? `Downloading v${version} · ${size}`
      : `正在下载 v${version} · ${size}`;
  } else if (status === "ready") {
    summary = isEn
      ? `Version v${version} is downloaded.`
      : `新版本 v${version} 已下载。`;
  } else if (status === "up-to-date") {
    summary = isEn
      ? `You're on the latest version (v${appVersion}).`
      : `已是最新版本（v${appVersion}）。`;
  } else if (status === "error") {
    summary = isEn ? `Update failed: ${error}` : `更新失败：${error}`;
  } else {
    summary = isEn
      ? "Checks for updates on launch and downloads new versions in the background."
      : "启动时自动检查更新，新版本会在后台下载。";
  }

  let action: React.ReactNode;
  if (status === "ready") {
    action = (
      <Button size="sm" onClick={onInstall}>
        {isEn ? "Restart to Update" : "重启以完成更新"}
      </Button>
    );
  } else if (status === "error") {
    action = (
      <Button size="sm" onClick={onRetry}>
        {isEn ? "Retry" : "重试"}
      </Button>
    );
  } else {
    action = (
      <Button size="sm" variant="outline" onClick={onCheck} disabled={status !== "idle" && status !== "up-to-date"}>
        {status === "checking"
          ? isEn
            ? "Checking…"
            : "正在检查…"
          : status === "downloading"
            ? isEn
              ? "Downloading…"
              : "正在下载…"
            : isEn
              ? "Check for Updates"
              : "检查更新"}
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-label={isEn ? "App updates" : "应用更新"}
      className="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-zinc-900">
            {isEn ? "App Updates" : "应用更新"}
          </div>
          <p
            role={status === "error" ? "alert" : undefined}
            className="mt-1 text-xs leading-relaxed text-zinc-500"
          >
            {summary}
          </p>
        </div>
        {action}
      </div>
      {status === "downloading" && percent != null && (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-200/80"
        >
          <div
            className="h-full bg-zinc-900 transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  );
}
