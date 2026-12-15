"use client";

import { useRouter } from "next/navigation";
import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Copy, Eye, EyeOff, KeyRound, Loader2, Plus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { inputClass, labelClass } from "@/components/admin/form-styles";

export interface ApiKeyCallItemView {
  success: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  ip: string | null;
  detail: string | null;
  timeText: string;
}

export interface ApiKeyStatsView {
  total: number;
  successCount: number;
  failedCount: number;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastIp: string | null;
  lastCallText: string | null;
}

export interface ApiKeyViewItem {
  id: string;
  name: string;
  keyPreview: string;
  keyPlain: string | null;
  enabled: boolean;
  lastUsedText: string | null;
  createdText: string;
  stats: ApiKeyStatsView | null;
  recentCalls: ApiKeyCallItemView[];
}

/**
 * v4.0.3 API Key 管理客户端（服务端预加载初始列表，变更经
 * /api/admin/api-keys 路由执行后 router.refresh() 回读最新状态）：
 * - 创建：POST → 完整 Key 随库存储，弹窗展示 + 复制，之后仍可随时在列表中查看；
 * - 停用/启用：PATCH（停用后外部接口立即拒绝该 Key）；
 * - 删除：DELETE（两步确认，防误删）；
 * - v4.0.5：列表 Key 列默认脱敏，眼睛按钮切换完整显示、复制按钮复制完整 Key；
 *   行点击展开/收起该 Key 的调用统计（成功/失败次数、平均与最近响应时长、
 *   调用方 IP）与最近调用明细。
 */
export function ApiKeysClient({ initialKeys }: { initialKeys: ApiKeyViewItem[] }) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createError, setCreateError] = useState("");
  const [createdKey, setCreatedKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null);

  const resetCreate = (): void => {
    setCreateName("");
    setCreateError("");
    setCreatedKey("");
    setCopied(false);
  };

  const createKey = async (): Promise<void> => {
    setCreateError("");
    setCreating(true);
    try {
      const response = await fetch("/api/admin/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: createName.trim() }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok: boolean; key?: string; error?: string }
        | null;
      if (!response.ok || !payload?.ok || !payload.key) {
        setCreateError(payload?.error ?? `创建失败（${response.status}）`);
        return;
      }
      setCreatedKey(payload.key);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
    }
  };

  const toggleKey = async (id: string, enabled: boolean): Promise<void> => {
    setBusyId(id);
    try {
      const response = await fetch("/api/admin/api-keys", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, enabled }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        console.error("[api-keys] 切换启用状态失败：", payload?.error ?? response.status);
        return;
      }
      router.refresh();
    } catch (error) {
      console.error("[api-keys] 切换启用状态失败：", error);
    } finally {
      setBusyId(null);
    }
  };

  const deleteKey = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      const response = await fetch(`/api/admin/api-keys?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        console.error("[api-keys] 删除失败：", payload?.error ?? response.status);
        return;
      }
      setConfirmDeleteId(null);
      if (expandedId === id) setExpandedId(null);
      router.refresh();
    } catch (error) {
      console.error("[api-keys] 删除失败：", error);
    } finally {
      setBusyId(null);
    }
  };

  const copyKey = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(createdKey);
      setCopied(true);
    } catch (error) {
      console.error("[api-keys] 复制失败：", error);
    }
  };

  const copyRowKey = async (key: ApiKeyViewItem): Promise<void> => {
    if (!key.keyPlain) return;
    try {
      await navigator.clipboard.writeText(key.keyPlain);
      setCopiedRowId(key.id);
      setTimeout(() => {
        setCopiedRowId((current) => (current === key.id ? null : current));
      }, 1500);
    } catch (error) {
      console.error("[api-keys] 复制失败：", error);
    }
  };

  const toggleReveal = (id: string): void => {
    setRevealedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpand = (id: string): void => {
    setExpandedId((current) => (current === id ? null : id));
  };

  const formatLatency = (ms: number | null): string =>
    ms === null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">API Key 管理</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            管理外部接口调用凭据（Authorization: Bearer&lt;apikey&gt;）。当前开放接口：
            <code className="mx-1 rounded bg-muted px-1.5 py-0.5 text-xs">POST /api/external/ads/publish</code>
            —— 立即发布已配置的广告（body 传 <code className="rounded bg-muted px-1 py-0.5 text-xs">campaignId</code>）。
            列表默认脱敏，可随时切换完整显示并复制；点击行可展开调用统计。
          </p>
        </div>
        <Dialog
          open={createOpen}
          onOpenChange={(next) => {
            setCreateOpen(next);
            if (next) resetCreate();
          }}
        >
          <DialogTrigger asChild>
            <button
              type="button"
              className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              新建 API Key
            </button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>新建 API Key</DialogTitle>
              <DialogDescription>
                创建后完整 Key 随库安全保存，可随时在列表中完整显示并复制，不再限制一次性查看。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <label className="block space-y-1">
                <span className={labelClass}>Key 名称（用途备注，如「广告主 A 的发布凭据」）</span>
                <input
                  value={createName}
                  onChange={(event) => setCreateName(event.target.value)}
                  maxLength={60}
                  className={inputClass}
                  placeholder="例如：联调测试 Key"
                />
              </label>
              {createError ? <p className="text-sm text-red-600">{createError}</p> : null}
              {createdKey ? (
                <div className="space-y-2 rounded-md border border-green-200 bg-green-50 p-3">
                  <p className="text-sm font-medium text-green-700">创建成功，已安全保存：</p>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1.5 text-xs">
                      {createdKey}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyKey()}
                      className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md border px-3 text-sm hover:bg-accent"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copied ? "已复制" : "复制"}
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    调用示例：Authorization: Bearer {createdKey.slice(0, 10)}…
                  </p>
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                {createdKey ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setCreateOpen(false);
                        router.refresh();
                      }}
                      className="inline-flex h-10 items-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      完成
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        resetCreate();
                        router.refresh();
                      }}
                      className="inline-flex h-10 items-center rounded-md border px-4 text-sm hover:bg-accent"
                    >
                      再创建一个
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={creating || !createName.trim()}
                    onClick={() => void createKey()}
                    className="inline-flex h-10 items-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {creating ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        创建中…
                      </span>
                    ) : (
                      "创建 Key"
                    )}
                  </button>
                )}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
            <tr>
              <th className="w-8 px-2 py-3" />
              <th className="px-4 py-3">名称</th>
              <th className="px-4 py-3">Key</th>
              <th className="px-4 py-3">状态</th>
              <th className="px-4 py-3">最近使用</th>
              <th className="px-4 py-3">创建时间</th>
              <th className="px-4 py-3">操作</th>
            </tr>
          </thead>
          <tbody>
            {initialKeys.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  还没有 API Key：点击右上角「新建 API Key」创建第一条调用凭据。
                </td>
              </tr>
            ) : (
              initialKeys.map((key) => {
                const revealed = revealedIds.has(key.id);
                const expanded = expandedId === key.id;
                return (
                  <Fragment key={key.id}>
                    <tr
                      className="cursor-pointer border-b align-top hover:bg-muted/20"
                      onClick={() => toggleExpand(key.id)}
                    >
                      <td className="px-2 py-3 text-muted-foreground">
                        {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-medium">{key.name}</span>
                      </td>
                      <td className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
                        <div className="flex items-center gap-1.5">
                          <code className="max-w-[340px] truncate rounded bg-muted px-2 py-1 text-xs">
                            {key.keyPlain && revealed ? key.keyPlain : key.keyPreview}
                          </code>
                          <button
                            type="button"
                            disabled={!key.keyPlain}
                            title={key.keyPlain ? (revealed ? "隐藏完整 Key" : "显示完整 Key") : "旧版 Key 未存储完整值，无法显示"}
                            onClick={() => toggleReveal(key.id)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {revealed && key.keyPlain ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={!key.keyPlain}
                            title={key.keyPlain ? "复制完整 Key" : "旧版 Key 未存储完整值，无法复制"}
                            onClick={() => void copyRowKey(key)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Copy className="h-3 w-3" />
                            {copiedRowId === key.id ? "已复制" : "复制"}
                          </button>
                        </div>
                        {!key.keyPlain ? (
                          <p className="mt-1 text-xs text-muted-foreground">旧版 Key 仅存哈希，完整值不可显示</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        {key.enabled ? (
                          <span className="inline-flex rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-xs text-green-700">
                            启用中
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs text-gray-500">
                            已停用
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {key.lastUsedText ?? "从未使用"}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">{key.createdText}</td>
                      <td className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyId === key.id}
                            onClick={() => void toggleKey(key.id, !key.enabled)}
                            className="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-accent disabled:opacity-50"
                          >
                            {busyId === key.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <>{key.enabled ? "停用" : "启用"}</>
                            )}
                          </button>
                          {confirmDeleteId === key.id ? (
                            <button
                              type="button"
                              disabled={busyId === key.id}
                              onClick={() => void deleteKey(key.id)}
                              className="inline-flex h-8 items-center rounded-md border border-red-300 bg-red-50 px-3 text-sm font-medium text-red-600 hover:bg-red-100 disabled:opacity-50"
                            >
                              {busyId === key.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <>确认删除？</>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyId === key.id}
                              onClick={() => setConfirmDeleteId(key.id)}
                              className="inline-flex h-8 items-center rounded-md border border-red-200 px-3 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expanded ? (
                      <tr className="border-b bg-muted/10">
                        <td colSpan={7} className="px-6 py-4">
                          <div className="space-y-3">
                            <div className="font-medium text-xs text-muted-foreground">
                              调用统计（点击行收起）
                            </div>
                            {!key.stats && key.recentCalls.length === 0 ? (
                              <p className="text-sm text-muted-foreground">还没有调用记录。</p>
                            ) : (
                              <>
                                <div className="flex flex-wrap gap-2 text-xs">
                                  <span className="rounded-md border bg-background px-2.5 py-1.5">
                                    总调用 <b>{key.stats?.total ?? 0}</b> 次
                                  </span>
                                  <span className="rounded-md border border-green-200 bg-green-50 px-2.5 py-1.5 text-green-700">
                                    成功 <b>{key.stats?.successCount ?? 0}</b> 次
                                  </span>
                                  <span className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-red-600">
                                    失败 <b>{key.stats?.failedCount ?? 0}</b> 次
                                  </span>
                                  <span className="rounded-md border bg-background px-2.5 py-1.5">
                                    平均响应 <b>{formatLatency(key.stats?.avgLatencyMs ?? null)}</b>
                                  </span>
                                  <span className="rounded-md border bg-background px-2.5 py-1.5">
                                    最近响应 <b>{formatLatency(key.stats?.lastLatencyMs ?? null)}</b>
                                  </span>
                                  <span className="rounded-md border bg-background px-2.5 py-1.5">
                                    最近调用方 IP <b>{key.stats?.lastIp ?? "—"}</b>
                                  </span>
                                  <span className="rounded-md border bg-background px-2.5 py-1.5">
                                    最近调用 <b>{key.stats?.lastCallText ?? "—"}</b>
                                  </span>
                                </div>
                                {key.recentCalls.length > 0 ? (
                                  <div className="overflow-x-auto rounded-md border bg-background">
                                    <table className="w-full text-left text-xs">
                                      <thead className="border-b bg-muted/30 text-muted-foreground">
                                        <tr>
                                          <th className="px-3 py-2">时间</th>
                                          <th className="px-3 py-2">结果</th>
                                          <th className="px-3 py-2">状态码</th>
                                          <th className="px-3 py-2">响应时长</th>
                                          <th className="px-3 py-2">调用方 IP</th>
                                          <th className="px-3 py-2">说明</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {key.recentCalls.map((call, index) => (
                                          <tr key={index} className="border-b last:border-0">
                                            <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                                              {call.timeText}
                                            </td>
                                            <td className="px-3 py-2">
                                              {call.success ? (
                                                <span className="text-green-700">成功</span>
                                              ) : (
                                                <span className="text-red-600">失败</span>
                                              )}
                                            </td>
                                            <td className="px-3 py-2 text-muted-foreground">{call.statusCode ?? "—"}</td>
                                            <td className="px-3 py-2 text-muted-foreground">
                                              {formatLatency(call.latencyMs)}
                                            </td>
                                            <td className="px-3 py-2 text-muted-foreground">{call.ip ?? "—"}</td>
                                            <td className="max-w-[320px] truncate px-3 py-2" title={call.detail ?? undefined}>
                                              {call.detail ?? "—"}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                ) : null}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="rounded-lg border bg-muted/20 p-4 text-sm">
        <div className="font-medium">外部发布接口说明</div>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li>
            请求：<code className="rounded bg-muted px-1.5 py-0.5 text-xs">POST /api/external/ads/publish</code>
            ，请求头 <code className="rounded bg-muted px-1.5 py-0.5 text-xs">Authorization: Bearer &lt;apikey&gt;</code>
            ，JSON 请求体传 <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{`{"campaignId": "12"}`}</code>。
          </li>
          <li>行为与管理后台「立即发布」完全一致：按关联广告机器人发布、置顶/联盟头/点击追踪照常、发布时段窗口外拒绝。</li>
          <li>响应契约：<code className="rounded bg-muted px-1.5 py-0.5 text-xs">{`{success, msg, data: {total, success, failed, pinned, errors}}`}</code>；鉴权失败返回 401。</li>
          <li>每次调用（成功/失败、响应时长、调用方 IP）自动计入统计，点击列表行展开查看。</li>
          <li>停用的 Key 立即失效；删除后不可恢复（调用方需重新申领新 Key）。</li>
        </ul>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
          <KeyRound className="h-3.5 w-3.5" />
          完整 Key 随库存储（支持随时完整显示与复制），同时保留 SHA-256 哈希用于鉴权比对。
        </p>
      </div>
    </div>
  );
}
