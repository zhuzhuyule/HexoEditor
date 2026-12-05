#!/usr/bin/env node
// Builds the macOS release bundles: Developer ID signed, notarized, stapled,
// with updater artifacts signed by the Tauri updater key.
//
//   node scripts/release-macos.mjs                build, notarize and verify
//   node scripts/release-macos.mjs --upload       also attach them to the GitHub release
//   node scripts/release-macos.mjs --upload-only  attach the bundles of a previous run, verified again
//
// Linux and Windows come from .github/workflows/release.yml. Uploading merges the
// darwin entries into the latest.json that workflow publishes, so upload once that
// workflow has finished for the tag; building can run while it is still going.
//
// Credentials come from the environment or from `.env.release.local` (gitignored):
//   APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TEAM_ID>)"
//   APPLE_ID=<apple id>
//   APPLE_PASSWORD=<app-specific password>
//   APPLE_TEAM_ID=<team id>
//   TAURI_SIGNING_PRIVATE_KEY=<path to the updater private key>
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { mergeUpdaterManifest } from "./lib/updater-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = JSON.parse(
  readFileSync(path.join(ROOT, "package.json"), "utf8")
).version;
const TAG = `v${VERSION}`;
const TARGETS = [
  { triple: "aarch64-apple-darwin", arch: "aarch64", platform: "darwin-aarch64" },
  { triple: "x86_64-apple-darwin", arch: "x64", platform: "darwin-x86_64" },
];
const CREDENTIALS = [
  "APPLE_SIGNING_IDENTITY",
  "APPLE_ID",
  "APPLE_PASSWORD",
  "APPLE_TEAM_ID",
  "TAURI_SIGNING_PRIVATE_KEY",
];

function sh(command, args, options = {}) {
  const capture = options.capture ?? false;
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? process.env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) {
    throw new Error(`${command} could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const status = result.signal
      ? `signal ${result.signal}`
      : `exit code ${result.status}`;
    const detail = capture ? String(result.stderr ?? "").trim() : "";
    throw new Error(
      `${command} ${args.join(" ")} failed with ${status}${detail ? `:\n${detail}` : ""}`
    );
  }
  return result.stdout ?? "";
}

function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const env = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return env;
}

function resolveBuildEnv() {
  const fileEnv = readEnvFile(path.join(ROOT, ".env.release.local"));
  const credential = (name) => process.env[name] ?? fileEnv[name];
  for (const name of CREDENTIALS) {
    if (!credential(name)) {
      throw new Error(
        `${name} is not set; export it or put it in .env.release.local`
      );
    }
  }
  const keyRef = credential("TAURI_SIGNING_PRIVATE_KEY").replace(
    /^~(?=$|\/)/,
    process.env.HOME
  );
  return {
    ...process.env,
    APPLE_SIGNING_IDENTITY: credential("APPLE_SIGNING_IDENTITY"),
    APPLE_ID: credential("APPLE_ID"),
    APPLE_PASSWORD: credential("APPLE_PASSWORD"),
    APPLE_TEAM_ID: credential("APPLE_TEAM_ID"),
    TAURI_SIGNING_PRIVATE_KEY: existsSync(keyRef)
      ? readFileSync(keyRef, "utf8")
      : keyRef,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
      credential("TAURI_SIGNING_PRIVATE_KEY_PASSWORD") ?? "",
    CI: "true",
  };
}

function locateOutputs(target) {
  const bundle = path.join(
    ROOT,
    "src-tauri/target",
    target.triple,
    "release/bundle"
  );
  const app = path.join(bundle, "macos/HexoEditor.app");
  const outputs = {
    app,
    updater: path.join(bundle, "macos/HexoEditor.app.tar.gz"),
    signature: path.join(bundle, "macos/HexoEditor.app.tar.gz.sig"),
    dmg: path.join(bundle, "dmg", `HexoEditor_${VERSION}_${target.arch}.dmg`),
  };
  return outputs;
}

function buildTarget(target, outputs, buildEnv) {
  console.log(`\n=== ${target.platform}: pnpm tauri build --target ${target.triple}`);
  sh("pnpm", ["tauri", "build", "--target", target.triple], {
    env: buildEnv,
  });
  for (const file of Object.values(outputs)) {
    if (!existsSync(file)) throw new Error(`missing bundle output: ${file}`);
  }

  // Tauri notarizes and staples the .app only; the .dmg needs its own ticket.
  console.log(`  Notarizing ${path.basename(outputs.dmg)}`);
  sh(
    "xcrun",
    [
      "notarytool",
      "submit",
      outputs.dmg,
      "--wait",
      "--apple-id",
      buildEnv.APPLE_ID,
      "--password",
      buildEnv.APPLE_PASSWORD,
      "--team-id",
      buildEnv.APPLE_TEAM_ID,
    ],
    { capture: true, env: buildEnv }
  );
  sh("xcrun", ["stapler", "staple", outputs.dmg], { capture: true });
}

function verifyGatekeeper(file, type) {
  const context = type === "open" ? ["--context", "context:primary-signature"] : [];
  console.log(`  Gatekeeper assessment of ${path.basename(file)}:`);
  // `spctl -v` reports its verdict on stderr, so let it through untouched.
  sh("spctl", ["--assess", "--type", type, ...context, "-v", file]);
}

function collectTarget(target, outputs) {
  for (const file of Object.values(outputs)) {
    if (!existsSync(file)) throw new Error(`missing bundle output: ${file}`);
  }
  sh("codesign", ["--verify", "--deep", "--strict", outputs.app], {
    capture: true,
  });
  sh("xcrun", ["stapler", "validate", outputs.app], { capture: true });
  sh("xcrun", ["stapler", "validate", outputs.dmg], { capture: true });
  verifyGatekeeper(outputs.app, "execute");
  verifyGatekeeper(outputs.dmg, "open");

  // The updater archive must carry the same stapled app as the .dmg does.
  const unpacked = mkdtempSync(path.join(tmpdir(), "hexoeditor-release-"));
  try {
    sh("tar", ["-xzf", outputs.updater, "-C", unpacked], { capture: true });
    const archivedApp = path.join(unpacked, "HexoEditor.app");
    sh("codesign", ["--verify", "--deep", "--strict", archivedApp], {
      capture: true,
    });
    sh("xcrun", ["stapler", "validate", archivedApp], { capture: true });
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }

  // Both architectures name their archive HexoEditor.app.tar.gz; give them
  // release-wide names.
  const staging = mkdtempSync(path.join(tmpdir(), "hexoeditor-assets-"));
  const file = `HexoEditor_${target.arch}.app.tar.gz`;
  copyFileSync(outputs.updater, path.join(staging, file));
  copyFileSync(outputs.signature, path.join(staging, `${file}.sig`));
  return {
    platform: target.platform,
    file,
    signature: readFileSync(outputs.signature, "utf8"),
    assets: [
      outputs.dmg,
      path.join(staging, file),
      path.join(staging, `${file}.sig`),
    ],
  };
}

function uploadReleaseAssets(results) {
  const repo = sh(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
    { capture: true }
  ).trim();
  sh("gh", ["release", "view", TAG, "--json", "name"], { capture: true });

  console.log(`\n=== Uploading to ${repo} ${TAG}`);
  sh("gh", [
    "release",
    "upload",
    TAG,
    ...results.flatMap((result) => result.assets),
    "--clobber",
  ]);

  const download = mkdtempSync(path.join(tmpdir(), "hexoeditor-manifest-"));
  try {
    sh("gh", [
      "release",
      "download",
      TAG,
      "--pattern",
      "latest.json",
      "--dir",
      download,
    ]);
    const merged = mergeUpdaterManifest(
      JSON.parse(readFileSync(path.join(download, "latest.json"), "utf8")),
      {
        version: VERSION,
        baseUrl: `https://github.com/${repo}/releases/download/${TAG}`,
        artifacts: Object.fromEntries(
          results.map((result) => [
            result.platform,
            { file: result.file, signature: result.signature },
          ])
        ),
      }
    );
    const manifestPath = path.join(download, "latest.json");
    writeFileSync(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
    sh("gh", ["release", "upload", TAG, manifestPath, "--clobber"]);
    console.log(
      `  latest.json now lists: ${Object.keys(merged.platforms).join(", ")}`
    );
  } finally {
    rmSync(download, { recursive: true, force: true });
  }
}

try {
  const upload = process.argv.includes("--upload");
  const uploadOnly = process.argv.includes("--upload-only");
  const buildEnv = uploadOnly ? process.env : resolveBuildEnv();
  const results = TARGETS.map((target) => {
    const outputs = locateOutputs(target);
    if (!uploadOnly) buildTarget(target, outputs, buildEnv);
    return collectTarget(target, outputs);
  });
  if (upload || uploadOnly) uploadReleaseAssets(results);
  console.log(
    `\n${TAG} macOS bundles are ready${upload || uploadOnly ? " and uploaded" : ""}:`
  );
  for (const result of results) {
    for (const asset of result.assets) console.log(`  ${asset}`);
  }
} catch (error) {
  console.error(`\nrelease-macos: ${error.message}`);
  process.exit(1);
}
