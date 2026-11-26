import { Check, Copy, Server, ShieldAlert, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { getMcpServerInfo, type McpServerInfo } from "@/lib/tauri/mcpApi";
import type { Locale } from "@/types";

export interface McpServerCardProps {
  activeSiteRoot?: string | null;
  locale?: Locale;
}

export function McpServerCard({
  activeSiteRoot,
  locale = "zh-CN",
}: McpServerCardProps) {
  const isEn = locale === "en-US";
  const normalizedSiteRoot = activeSiteRoot?.trim() || null;

  const [serverInfo, setServerInfo] = useState<McpServerInfo | null>(null);
  const [bindActiveSite, setBindActiveSite] = useState<boolean>(
    Boolean(normalizedSiteRoot)
  );
  const [allowPublish, setAllowPublish] = useState<boolean>(false);
  const [allowDelete, setAllowDelete] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setBindActiveSite(Boolean(normalizedSiteRoot));
  }, [normalizedSiteRoot]);

  useEffect(() => {
    let cancelled = false;
    void getMcpServerInfo(normalizedSiteRoot)
      .then((info) => {
        if (!cancelled) {
          setServerInfo(info);
        }
      })
      .catch(() => {
        // Keep previous info on transient IPC failure
      });
    return () => {
      cancelled = true;
    };
  }, [normalizedSiteRoot]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const binaryPath =
    serverInfo?.binaryPath ??
    "/Applications/HexoEditor.app/Contents/MacOS/hexo-editor";
  const supportedClients = serverInfo?.supportedClients ?? [
    "Claude Desktop",
    "Cursor",
    "Antigravity",
    "OpenCode",
  ];

  const dynamicArgs = useMemo(() => {
    const args = ["--mcp"];
    if (bindActiveSite && normalizedSiteRoot) {
      args.push("--site", normalizedSiteRoot);
    }
    if (allowPublish) {
      args.push("--allow-publish");
    }
    if (allowDelete) {
      args.push("--allow-delete");
    }
    return args;
  }, [bindActiveSite, normalizedSiteRoot, allowPublish, allowDelete]);

  const configSnippet = useMemo(() => {
    return JSON.stringify(
      {
        mcpServers: {
          "hexo-editor": {
            command: binaryPath,
            args: dynamicArgs,
          },
        },
      },
      null,
      2
    );
  }, [binaryPath, dynamicArgs]);

  const handleCopyConfig = async () => {
    try {
      await navigator.clipboard.writeText(configSnippet);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard write may be blocked in restricted browser contexts
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-3.5 text-zinc-800">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Server className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span className="text-xs font-semibold text-zinc-900">
              {isEn ? "Built-in MCP Stdio Server" : "内置 MCP Stdio 服务"}
            </span>
            <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-600">
              hexo-editor
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
            {isEn
              ? "Expose your Hexo/Hugo site as local MCP tools & resources over stdio."
              : "通过标准输入输出（stdio）向本地 AI 客户端开放 Hexo/Hugo 站点工具与资源。"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {supportedClients.map((client) => (
            <span
              key={client}
              className="rounded border border-zinc-200/80 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500"
            >
              {client}
            </span>
          ))}
        </div>
      </div>

      <div className="rounded-md border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-zinc-500">
          <Terminal className="h-3 w-3 shrink-0" />
          <span>{isEn ? "Executable Path" : "可执行文件路径"}</span>
        </div>
        <div className="mt-1 select-all break-all font-mono text-[11px] text-zinc-700">
          {binaryPath}
        </div>
      </div>

      <div className="divide-y divide-zinc-100 rounded-md border border-zinc-200/80 bg-white px-3">
        <div className="flex items-center justify-between gap-4 py-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-800">
              {isEn ? "Bind Active Site (--site)" : "绑定当前站点（--site）"}
            </div>
            <div className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-400">
              {normalizedSiteRoot ??
                (isEn
                  ? "No active site open; tools can still pass site_root."
                  : "当前未打开站点，调用工具时仍可传 site_root。")}
            </div>
          </div>
          <Switch
            checked={bindActiveSite && Boolean(normalizedSiteRoot)}
            disabled={!normalizedSiteRoot}
            onCheckedChange={setBindActiveSite}
            aria-label={isEn ? "Bind active site" : "绑定当前站点"}
          />
        </div>

        <div className="flex items-center justify-between gap-4 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-800">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>--allow-publish</span>
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-400">
              {isEn
                ? "Allow publish_site deployments (still requires confirm: true)."
                : "允许执行 publish_site 部署（仍需传入 confirm: true）。"}
            </div>
          </div>
          <Switch
            checked={allowPublish}
            onCheckedChange={setAllowPublish}
            aria-label="--allow-publish"
          />
        </div>

        <div className="flex items-center justify-between gap-4 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-800">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-600" />
              <span>--allow-delete</span>
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-400">
              {isEn
                ? "Allow delete_post file removal (still requires confirm: true)."
                : "允许执行 delete_post 删除文章（仍需传入 confirm: true）。"}
            </div>
          </div>
          <Switch
            checked={allowDelete}
            onCheckedChange={setAllowDelete}
            aria-label="--allow-delete"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-zinc-600">
            {isEn ? "MCP Client Configuration (mcpServers)" : "MCP 客户端配置（mcpServers）"}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleCopyConfig()}
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" />
                <span>{isEn ? "Copied" : "已复制"}</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>{isEn ? "Copy JSON" : "复制 JSON"}</span>
              </>
            )}
          </Button>
        </div>
        <pre className="max-h-48 overflow-auto rounded-md border border-zinc-200 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-800">
          {configSnippet}
        </pre>
      </div>

      <div className="rounded-md border border-zinc-200/70 bg-zinc-50/50 px-2.5 py-2 text-[11px] leading-relaxed text-zinc-500">
        {isEn
          ? "Capabilities: Read & Search (site info, posts, full-text search, unused images), Write (create, update, draft toggle, rename), Build (generate/clean), Guarded Publish/Delete, plus site context & posts resources."
          : "能力概览：只读检索（站点信息、文章列表、全文搜索、未引用图片扫描）、写作管理（新建、更新、草稿切换、重命名）、构建清理、受保护的发布/删除，以及站点上下文与文章索引资源。"}
      </div>
    </div>
  );
}
