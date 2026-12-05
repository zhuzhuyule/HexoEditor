import { describe, expect, it, vi } from "vitest";

import {
  createUpdaterStore,
  type AppUpdateArtifact,
  type AppUpdaterClient,
  type UpdateProgress,
} from "@/stores/useUpdaterStore";

type ProgressHandler = (progress: UpdateProgress) => void;

function makeArtifact(version: string) {
  const download = vi.fn(
    async (onProgress?: ProgressHandler): Promise<void> => {
      onProgress?.({ downloaded: 0, total: 100 });
      onProgress?.({ downloaded: 100, total: 100 });
    }
  );
  const install = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const artifact: AppUpdateArtifact = {
    version,
    date: "2026-12-05T00:00:00Z",
    notes: "release notes",
    download,
    install,
    close,
  };
  return { artifact, download, install, close };
}

function makeClient(
  announce: () => Promise<AppUpdateArtifact | null>
): AppUpdaterClient {
  return { check: vi.fn(announce), relaunch: vi.fn(async () => {}) };
}

describe("updater store", () => {
  it("reports up-to-date when the endpoint announces nothing", async () => {
    const client = makeClient(async () => null);
    const store = createUpdaterStore(client);

    await store.getState().check();

    expect(store.getState().status).toBe("up-to-date");
    expect(store.getState().version).toBeNull();
  });

  it("downloads an announced update in the background and becomes ready", async () => {
    const { artifact, download } = makeArtifact("2.0.1");
    const client = makeClient(async () => artifact);
    const store = createUpdaterStore(client);

    await store.getState().check();

    expect(download).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({
      status: "ready",
      version: "2.0.1",
      notes: "release notes",
      progress: { downloaded: 100, total: 100 },
      error: null,
    });
  });

  it("reports a failed check as an error without touching the version", async () => {
    const client = makeClient(async () => {
      throw new Error("offline");
    });
    const store = createUpdaterStore(client);

    await store.getState().check();

    expect(store.getState()).toMatchObject({
      status: "error",
      error: "offline",
      version: null,
    });
  });

  it("surfaces a failed download and retries it without checking again", async () => {
    const { artifact, download } = makeArtifact("2.0.1");
    download.mockRejectedValueOnce(new Error("disk full"));
    const client = makeClient(async () => artifact);
    const store = createUpdaterStore(client);

    await store.getState().check();
    expect(store.getState()).toMatchObject({
      status: "error",
      error: "disk full",
      version: "2.0.1",
    });

    await store.getState().retry();

    expect(client.check).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toBe("ready");
  });

  it("re-checks on retry when the original check failed", async () => {
    const { artifact } = makeArtifact("2.0.1");
    const client = makeClient(
      vi.fn<() => Promise<AppUpdateArtifact | null>>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(artifact) as () => Promise<AppUpdateArtifact | null>
    );
    const store = createUpdaterStore(client);

    await store.getState().check();
    await store.getState().retry();

    expect(client.check).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({
      status: "ready",
      version: "2.0.1",
    });
  });

  it("installs the downloaded update before relaunching", async () => {
    const { artifact, install } = makeArtifact("2.0.1");
    const client = makeClient(async () => artifact);
    const store = createUpdaterStore(client);
    await store.getState().check();

    await store.getState().installAndRelaunch();

    expect(install).toHaveBeenCalledTimes(1);
    expect(client.relaunch).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(client.relaunch).mock.invocationCallOrder[0]
    ).toBeGreaterThan(install.mock.invocationCallOrder[0]);
  });

  it("reports a failed install and keeps the update ready to retry", async () => {
    const { artifact, install } = makeArtifact("2.0.1");
    install.mockRejectedValueOnce(new Error("permission denied"));
    const client = makeClient(async () => artifact);
    const store = createUpdaterStore(client);
    await store.getState().check();

    await store.getState().installAndRelaunch();

    expect(client.relaunch).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({
      status: "error",
      error: "permission denied",
      version: "2.0.1",
    });
  });

  it("keeps the update installable after the banner is dismissed", async () => {
    const { artifact, install } = makeArtifact("2.0.1");
    const client = makeClient(async () => artifact);
    const store = createUpdaterStore(client);
    await store.getState().check();

    store.getState().dismissBanner();
    await store.getState().installAndRelaunch();

    expect(store.getState()).toMatchObject({
      bannerDismissed: true,
      status: "ready",
    });
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("ignores a second check while the first is still running", async () => {
    let resolveCheck: ((value: AppUpdateArtifact | null) => void) | undefined;
    const client = makeClient(
      () =>
        new Promise<AppUpdateArtifact | null>((resolve) => {
          resolveCheck = resolve;
        })
    );
    const store = createUpdaterStore(client);

    const first = store.getState().check();
    await store.getState().check();
    expect(store.getState().status).toBe("checking");

    resolveCheck?.(null);
    await first;

    expect(client.check).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toBe("up-to-date");
  });

  it("releases a pending update that a later check no longer announces", async () => {
    const { artifact, close } = makeArtifact("2.0.1");
    const client = makeClient(
      vi
        .fn<() => Promise<AppUpdateArtifact | null>>()
        .mockResolvedValueOnce(artifact)
        .mockResolvedValueOnce(null)
    );
    const store = createUpdaterStore(client);
    await store.getState().check();
    store.getState().dismissBanner();

    await store.getState().check();

    expect(close).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({
      status: "up-to-date",
      version: null,
      bannerDismissed: false,
    });
  });
});
