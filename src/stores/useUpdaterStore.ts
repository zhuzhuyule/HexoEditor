import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";

import { tauriUpdaterClient } from "@/lib/tauri/updater";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "error";

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

/** An update announced by the release endpoint, held until it is installed or released. */
export interface AppUpdateArtifact {
  version: string;
  date?: string;
  notes?: string;
  download(onProgress?: (progress: UpdateProgress) => void): Promise<void>;
  install(): Promise<void>;
  close(): Promise<void>;
}

export interface AppUpdaterClient {
  check(): Promise<AppUpdateArtifact | null>;
  /** Restarts the app wherever the installer does not do that on its own. */
  relaunch(): Promise<void>;
}

interface UpdaterState {
  status: UpdaterStatus;
  /** Version of the update currently held; `null` while none is. */
  version: string | null;
  notes: string | null;
  progress: UpdateProgress;
  error: string | null;
  bannerDismissed: boolean;
  /** Checks the endpoint and, when an update is announced, downloads it right away. */
  check: () => Promise<void>;
  retry: () => Promise<void>;
  installAndRelaunch: () => Promise<void>;
  dismissBanner: () => void;
}

const NO_PROGRESS: UpdateProgress = { downloaded: 0, total: null };

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createUpdaterStore(
  client: AppUpdaterClient
): UseBoundStore<StoreApi<UpdaterState>> {
  let artifact: AppUpdateArtifact | null = null;
  let busy = false;

  return create<UpdaterState>((set, get) => {
    const download = async (target: AppUpdateArtifact) => {
      set({
        status: "downloading",
        error: null,
        version: target.version,
        notes: target.notes ?? null,
        progress: NO_PROGRESS,
      });
      try {
        await target.download((progress) => set({ progress }));
        set({ status: "ready", bannerDismissed: false });
      } catch (error) {
        set({ status: "error", error: toMessage(error) });
      }
    };

    return {
      status: "idle",
      version: null,
      notes: null,
      progress: NO_PROGRESS,
      error: null,
      bannerDismissed: false,

      check: async () => {
        if (busy) return;
        busy = true;
        set({ status: "checking", error: null });
        try {
          const found = await client.check();
          const previous = artifact;
          artifact = found;
          if (previous && previous !== found) {
            void previous.close().catch(() => {});
          }
          if (!found) {
            set({
              status: "up-to-date",
              version: null,
              notes: null,
              progress: NO_PROGRESS,
              bannerDismissed: false,
            });
            return;
          }
          await download(found);
        } catch (error) {
          set({ status: "error", error: toMessage(error) });
        } finally {
          busy = false;
        }
      },

      retry: async () => {
        if (busy) return;
        const target = artifact;
        if (!target) {
          await get().check();
          return;
        }
        busy = true;
        try {
          await download(target);
        } finally {
          busy = false;
        }
      },

      installAndRelaunch: async () => {
        const target = artifact;
        if (!target || get().status !== "ready") return;
        try {
          await target.install();
          await client.relaunch();
        } catch (error) {
          set({ status: "error", error: toMessage(error) });
        }
      },

      dismissBanner: () => set({ bannerDismissed: true }),
    };
  });
}

export const useUpdaterStore = createUpdaterStore(tauriUpdaterClient);
