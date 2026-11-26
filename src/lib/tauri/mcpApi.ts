import { invoke } from "@tauri-apps/api/core";

import { isTauriRuntime } from "./api";

export interface McpServerInfo {
  binaryPath: string;
  recommendedArgs: string[];
  exampleConfigJson: string;
  supportedClients: string[];
}

const DEFAULT_SUPPORTED_CLIENTS = [
  "Claude Desktop",
  "Cursor",
  "Antigravity",
  "OpenCode",
];

function buildFallbackInfo(siteRoot?: string | null): McpServerInfo {
  const binaryPath = "/Applications/HexoEditor.app/Contents/MacOS/hexo-editor";
  const trimmedSite = siteRoot?.trim();
  const recommendedArgs = trimmedSite
    ? ["--mcp", "--site", trimmedSite]
    : ["--mcp"];
  const exampleConfigJson = JSON.stringify(
    {
      mcpServers: {
        "hexo-editor": {
          command: binaryPath,
          args: recommendedArgs,
        },
      },
    },
    null,
    2
  );

  return {
    binaryPath,
    recommendedArgs,
    exampleConfigJson,
    supportedClients: DEFAULT_SUPPORTED_CLIENTS,
  };
}

export async function getMcpServerInfo(
  siteRoot?: string | null
): Promise<McpServerInfo> {
  if (!isTauriRuntime()) {
    return buildFallbackInfo(siteRoot);
  }
  return invoke<McpServerInfo>("get_mcp_server_info", {
    siteRoot: siteRoot?.trim() || null,
  });
}
