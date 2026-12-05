import { describe, expect, it } from "vitest";

import { mergeUpdaterManifest } from "./updater-manifest.mjs";

const BASE_URL = "https://example.test/owner/repo/releases/download/v2.0.0";

const CI_MANIFEST = {
  version: "2.0.0",
  notes: "See CHANGELOG.md",
  pub_date: "2026-12-05T09:00:00Z",
  platforms: {
    "linux-x86_64": {
      signature: "linux-sig",
      url: `${BASE_URL}/HexoEditor_2.0.0_amd64.AppImage`,
    },
    "windows-x86_64": {
      signature: "windows-sig",
      url: `${BASE_URL}/HexoEditor_2.0.0_x64-setup.exe.zip`,
    },
  },
};

const DARWIN_ARTIFACTS = {
  "darwin-aarch64": {
    file: "HexoEditor_aarch64.app.tar.gz",
    signature: "arm64-sig\n",
  },
  "darwin-x86_64": {
    file: "HexoEditor_x64.app.tar.gz",
    signature: "x64-sig\n",
  },
};

describe("mergeUpdaterManifest", () => {
  it("keeps the CI-built platforms and adds the signed macOS artifacts", () => {
    const merged = mergeUpdaterManifest(CI_MANIFEST, {
      version: "2.0.0",
      baseUrl: BASE_URL,
      artifacts: DARWIN_ARTIFACTS,
    });

    expect(merged).toEqual({
      ...CI_MANIFEST,
      platforms: {
        ...CI_MANIFEST.platforms,
        "darwin-aarch64": {
          signature: "arm64-sig\n",
          url: `${BASE_URL}/HexoEditor_aarch64.app.tar.gz`,
        },
        "darwin-x86_64": {
          signature: "x64-sig\n",
          url: `${BASE_URL}/HexoEditor_x64.app.tar.gz`,
        },
      },
    });
  });

  it("leaves the manifest it was given untouched", () => {
    mergeUpdaterManifest(CI_MANIFEST, {
      version: "2.0.0",
      baseUrl: BASE_URL,
      artifacts: DARWIN_ARTIFACTS,
    });

    expect(Object.keys(CI_MANIFEST.platforms)).toEqual([
      "linux-x86_64",
      "windows-x86_64",
    ]);
  });

  it("refuses a manifest that belongs to another version", () => {
    expect(() =>
      mergeUpdaterManifest(CI_MANIFEST, {
        version: "2.0.1",
        baseUrl: BASE_URL,
        artifacts: DARWIN_ARTIFACTS,
      })
    ).toThrow(/2\.0\.1/);
  });

  it("refuses a missing manifest instead of publishing a partial one", () => {
    expect(() =>
      mergeUpdaterManifest(undefined, {
        version: "2.0.0",
        baseUrl: BASE_URL,
        artifacts: DARWIN_ARTIFACTS,
      })
    ).toThrow(/latest\.json/);
  });

  it("replaces a stale entry for a platform it rebuilds", () => {
    const stale = {
      ...CI_MANIFEST,
      platforms: {
        ...CI_MANIFEST.platforms,
        "darwin-aarch64": { signature: "stale-sig", url: `${BASE_URL}/old` },
      },
    };

    const merged = mergeUpdaterManifest(stale, {
      version: "2.0.0",
      baseUrl: BASE_URL,
      artifacts: DARWIN_ARTIFACTS,
    });

    expect(merged.platforms["darwin-aarch64"]).toEqual({
      signature: "arm64-sig\n",
      url: `${BASE_URL}/HexoEditor_aarch64.app.tar.gz`,
    });
  });
});
