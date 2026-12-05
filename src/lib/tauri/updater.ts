import { relaunch as relaunchProcess } from "@tauri-apps/plugin-process";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";

import type {
  AppUpdateArtifact,
  AppUpdaterClient,
} from "@/stores/useUpdaterStore";

function toArtifact(update: Update): AppUpdateArtifact {
  return {
    version: update.version,
    date: update.date,
    notes: update.body,
    download: async (onProgress) => {
      let downloaded = 0;
      let total: number | null = null;
      await update.download((event: DownloadEvent) => {
        if (event.event === "Started") {
          downloaded = 0;
          total = event.data.contentLength ?? null;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
        }
        onProgress?.({ downloaded, total });
      });
    },
    install: () => update.install(),
    close: () => update.close(),
  };
}

/**
 * The Windows installer closes and restarts the app itself: `install()` never
 * resolves there, so asking for a relaunch would race the installer.
 */
export const tauriUpdaterClient: AppUpdaterClient = {
  check: async () => {
    const update = await check();
    return update ? toArtifact(update) : null;
  },
  relaunch: async () => {
    if (/Win/i.test(navigator.platform || navigator.userAgent)) return;
    await relaunchProcess();
  },
};
