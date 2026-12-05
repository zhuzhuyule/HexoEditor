import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  CopyPlus,
  FileDiff,
  Lock,
  RefreshCw,
  Save,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { computeLineDiffWithStats } from "@/lib/ai/diff";
import { getMessages } from "@/lib/i18n";
import * as api from "@/lib/tauri/api";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type { EditorTab } from "@/types";

interface ExternalChangeBannerProps {
  tab: EditorTab;
}

export function ExternalChangeBanner({ tab }: ExternalChangeBannerProps) {
  const {
    locale,
    reloadTabFromDisk,
    dismissExternalChange,
    dismissAutoSyncNotice,
    forkTabConflictCopy,
    saveTab,
  } = useAppStore();
  const msg = getMessages(locale);

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
  const [fetchedDiskContent, setFetchedDiskContent] = useState<string | null>(
    null
  );
  const [loadingDisk, setLoadingDisk] = useState(false);
  const [forking, setForking] = useState(false);

  const diskContent = tab.externalDiskContent ?? fetchedDiskContent;

  useEffect(() => {
    setFetchedDiskContent(null);
    if (!tab.externalChange) {
      setDiffOpen(false);
    }
  }, [tab.id, tab.externalChange]);

  useEffect(() => {
    if (
      !diffOpen ||
      tab.externalDiskContent != null ||
      !tab.filePath ||
      fetchedDiskContent !== null
    ) {
      return;
    }
    let cancelled = false;
    setLoadingDisk(true);
    void api
      .readDocument(tab.filePath)
      .then((doc) => {
        if (!cancelled) {
          setFetchedDiskContent(doc.content);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedDiskContent("");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDisk(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [diffOpen, fetchedDiskContent, tab.externalDiskContent, tab.filePath]);

  const diffResult = useMemo(() => {
    if (!diffOpen || diskContent === null) return null;
    return computeLineDiffWithStats(diskContent, tab.content);
  }, [diffOpen, diskContent, tab.content]);

  const handleForkCopy = async () => {
    if (forking) return;
    setForking(true);
    try {
      setDiffOpen(false);
      await forkTabConflictCopy(tab.id);
    } finally {
      setForking(false);
    }
  };

  if (!tab.externalChange && tab.autoSyncedAt) {
    return (
      <div
        data-testid="external-auto-sync-banner"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200/80 bg-emerald-50/85 px-3 py-1.5 text-xs text-emerald-900 [[data-theme-mode='dark']_&]:border-emerald-800/60 [[data-theme-mode='dark']_&]:bg-emerald-950/45 [[data-theme-mode='dark']_&]:text-emerald-200"
      >
        <div className="flex min-w-0 items-center gap-2">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 [[data-theme-mode='dark']_&]:text-emerald-400" />
          <span className="truncate">{msg.external.autoSynced}</span>
        </div>
        <button
          type="button"
          title={msg.external.closeNotice}
          aria-label={msg.external.closeNotice}
          onClick={() => dismissAutoSyncNotice(tab.id)}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-emerald-700/80 transition-colors hover:bg-emerald-200/60 hover:text-emerald-950 cursor-pointer [[data-theme-mode='dark']_&]:text-emerald-300/80 [[data-theme-mode='dark']_&]:hover:bg-emerald-900/60 [[data-theme-mode='dark']_&]:hover:text-emerald-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (!tab.externalChange) return null;

  return (
    <>
      <div
        data-testid="external-conflict-banner"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-3 py-1.5 text-xs text-amber-900 [[data-theme-mode='dark']_&]:border-amber-800/60 [[data-theme-mode='dark']_&]:bg-amber-950/45 [[data-theme-mode='dark']_&]:text-amber-200"
      >
        <div className="flex min-w-0 items-center gap-2">
          {tab.isDirty ? (
            <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600 [[data-theme-mode='dark']_&]:text-amber-400" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 [[data-theme-mode='dark']_&]:text-amber-400" />
          )}
          <span className="truncate">
            {tab.isDirty ? msg.external.changedDirty : msg.external.changedClean}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {tab.isDirty && tab.filePath && (
            <>
              <Button
                size="xs"
                variant="outline"
                className="border-amber-300 bg-white text-amber-900 hover:bg-amber-100 [[data-theme-mode='dark']_&]:border-amber-700/70 [[data-theme-mode='dark']_&]:bg-amber-950/60 [[data-theme-mode='dark']_&]:text-amber-100 [[data-theme-mode='dark']_&]:hover:bg-amber-900/60"
                onClick={() => setDiffOpen(true)}
              >
                <FileDiff className="h-3 w-3" />
                {msg.external.viewDiff}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={forking}
                className="border-amber-300 bg-white text-amber-900 hover:bg-amber-100 [[data-theme-mode='dark']_&]:border-amber-700/70 [[data-theme-mode='dark']_&]:bg-amber-950/60 [[data-theme-mode='dark']_&]:text-amber-100 [[data-theme-mode='dark']_&]:hover:bg-amber-900/60"
                onClick={() => void handleForkCopy()}
              >
                <CopyPlus className="h-3 w-3" />
                {msg.external.forkCopy}
              </Button>
            </>
          )}
          <Button
            size="xs"
            variant="outline"
            className="border-amber-300 bg-white text-amber-900 hover:bg-amber-100 [[data-theme-mode='dark']_&]:border-amber-700/70 [[data-theme-mode='dark']_&]:bg-amber-950/60 [[data-theme-mode='dark']_&]:text-amber-100 [[data-theme-mode='dark']_&]:hover:bg-amber-900/60"
            onClick={() => void reloadTabFromDisk(tab.id)}
          >
            <RefreshCw className="h-3 w-3" />
            {tab.isDirty ? msg.external.reloadOverwrite : msg.external.reload}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="text-amber-700 hover:bg-amber-100 [[data-theme-mode='dark']_&]:text-amber-300 [[data-theme-mode='dark']_&]:hover:bg-amber-900/50"
            onClick={() => dismissExternalChange(tab.id)}
          >
            <X className="h-3 w-3" />
            {msg.external.ignore}
          </Button>
        </div>
      </div>

      <Dialog open={diffOpen} onOpenChange={setDiffOpen}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden">
          <DialogHeader className="border-b border-zinc-200/80 px-5 py-3.5 mb-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
              <div className="min-w-0 space-y-0.5">
                <DialogTitle className="flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-amber-600 [[data-theme-mode='dark']_&]:text-amber-400" />
                  <span>{msg.external.diffTitle}</span>
                  {diffResult && (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-normal">
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 [[data-theme-mode='dark']_&]:text-emerald-300">
                        +{diffResult.stats.addedLines}
                      </span>
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-700 [[data-theme-mode='dark']_&]:text-rose-300">
                        -{diffResult.stats.removedLines}
                      </span>
                    </span>
                  )}
                </DialogTitle>
                <DialogDescription className="truncate font-mono text-[11px]">
                  {tab.filePath || msg.external.diffDesc}
                </DialogDescription>
              </div>

              <div className="inline-flex items-center rounded-md bg-zinc-200/60 p-0.5">
                <button
                  type="button"
                  onClick={() => setDiffMode("unified")}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer",
                    diffMode === "unified"
                      ? "bg-white text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  )}
                >
                  <FileDiff className="h-3 w-3" />
                  <span>{msg.external.diffModeUnified}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDiffMode("split")}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer",
                    diffMode === "split"
                      ? "bg-white text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  )}
                >
                  <Columns2 className="h-3 w-3" />
                  <span>{msg.external.diffModeSplit}</span>
                </button>
              </div>
            </div>
          </DialogHeader>

          <div className="max-h-[60vh] overflow-auto bg-zinc-50/50 text-xs font-mono">
            {loadingDisk ? (
              <div className="flex h-40 items-center justify-center text-zinc-400">
                ...
              </div>
            ) : diffMode === "unified" && diffResult ? (
              <div className="divide-y divide-zinc-100/70">
                <div className="flex items-center justify-between bg-zinc-100/80 px-4 py-1.5 font-sans text-[11px] text-zinc-500">
                  <span>
                    <span className="mr-3 text-rose-600 [[data-theme-mode='dark']_&]:text-rose-400">
                      - {msg.external.diskVersionLabel}
                    </span>
                    <span className="text-emerald-600 [[data-theme-mode='dark']_&]:text-emerald-400">
                      + {msg.external.localVersionLabel}
                    </span>
                  </span>
                </div>
                <div className="py-1">
                  {diffResult.hunks.map((hunk, idx) => (
                    <div
                      key={idx}
                      className={cn(
                        "flex items-start gap-2 px-4 py-0.5 whitespace-pre-wrap break-all leading-relaxed",
                        hunk.type === "added" &&
                          "bg-emerald-500/12 text-emerald-900 [[data-theme-mode='dark']_&]:text-emerald-200",
                        hunk.type === "removed" &&
                          "bg-rose-500/12 text-rose-900 [[data-theme-mode='dark']_&]:text-rose-200",
                        hunk.type === "equal" && "text-zinc-600"
                      )}
                    >
                      <span className="w-4 shrink-0 select-none text-zinc-400">
                        {hunk.type === "added"
                          ? "+"
                          : hunk.type === "removed"
                            ? "-"
                            : " "}
                      </span>
                      <span className="min-w-0 flex-1">{hunk.text || " "}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 divide-y divide-zinc-200 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                <div className="flex min-w-0 flex-col">
                  <div className="border-b border-zinc-200/80 bg-zinc-100/80 px-3.5 py-1.5 font-sans text-[11px] font-medium text-zinc-600">
                    {msg.external.diskVersionLabel}
                  </div>
                  <pre className="flex-1 overflow-auto p-3.5 whitespace-pre-wrap break-words text-zinc-700 leading-relaxed">
                    {diskContent ?? ""}
                  </pre>
                </div>
                <div className="flex min-w-0 flex-col">
                  <div className="border-b border-zinc-200/80 bg-zinc-100/80 px-3.5 py-1.5 font-sans text-[11px] font-medium text-zinc-600">
                    {msg.external.localVersionLabel}
                  </div>
                  <pre className="flex-1 overflow-auto p-3.5 whitespace-pre-wrap break-words text-zinc-700 leading-relaxed">
                    {tab.content}
                  </pre>
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="mt-0 border-t border-zinc-200/80 bg-white px-5 py-3">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDiffOpen(false);
                dismissExternalChange(tab.id);
              }}
            >
              {msg.external.ignore}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDiffOpen(false);
                void reloadTabFromDisk(tab.id);
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {msg.external.reloadOverwrite}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDiffOpen(false);
                void saveTab(tab.id);
              }}
            >
              <Save className="h-3.5 w-3.5" />
              {msg.external.overwriteDisk}
            </Button>
            <Button
              size="sm"
              disabled={forking}
              onClick={() => void handleForkCopy()}
            >
              <CopyPlus className="h-3.5 w-3.5" />
              {msg.external.forkCopy}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
