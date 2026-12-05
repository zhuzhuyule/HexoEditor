/**
 * Adds locally built updater entries to the `latest.json` that tauri-action
 * publishes for the CI-built platforms.
 *
 * @param {object | undefined} manifest The `latest.json` currently on the release.
 * @param {object} patch
 * @param {string} patch.version Release version; must match `manifest.version`.
 * @param {string} patch.baseUrl Release download URL, without a trailing slash.
 * @param {Record<string, { file: string, signature: string }>} patch.artifacts
 *   Updater platform key → the signed artifact on the release and its `.sig` content.
 * @returns {object} The manifest with every artifact's platform entry (re)placed.
 */
export function mergeUpdaterManifest(manifest, { version, baseUrl, artifacts }) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error(
      "latest.json is missing from the release; nothing to add macOS entries to"
    );
  }
  if (manifest.version !== version) {
    throw new Error(
      `latest.json describes v${manifest.version}, not v${version}; refusing to mix releases`
    );
  }
  const platforms = { ...(manifest.platforms ?? {}) };
  for (const [platform, artifact] of Object.entries(artifacts)) {
    platforms[platform] = {
      signature: artifact.signature,
      url: `${baseUrl}/${encodeURIComponent(artifact.file)}`,
    };
  }
  return { ...manifest, platforms };
}
