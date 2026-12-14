"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Copy, KeyRound, Loader2, Plus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { inputClass, labelClass } from "@/components/admin/form-styles";

export interface ApiKeyViewItem {
  id: string;
  name: string;
  keyPreview: string;
  enabled: boolean;
  lastUsedText: string | null;
  createdText: string;
}

/**
 * v4.0.3 API Key 管理客户端（服务端预加载初始列表，变更经
 * /api/admin/api-keys 路由执行后 router.refresh() 回读最新状态）：
 * - 创建：POST → 完整 Key 仅在创建响应中返回一次，弹窗内展示 + 复制；
 * - 停用/启用：PATCH（停用后外部接口立即拒绝该 Key）；
 * - 删除：DELETE（两步确认，防误删）。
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">API Key 管理</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            管理外部接口调用凭据（Authorization: Bearer&lt;apikey&gt;）。当前开放接口：
            <code className="mx-1 rounded bg-muted px-1.5 py-0.5 text-xs">POST /api/external/ads/publish</code>
            —— 立即发布已配置的广告（body 传 <code className="rounded bg-muted px-1 py-0.5 text-xs">campaignId</code>）。
            完整 Key 仅创建时展示一次，库内只存哈希，请妥善保管。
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
                创建后完整 Key 仅展示一次；离开弹窗后无法再次查看，请立即复制保存。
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
                  <p className="text-sm font-medium text-green-700">创建成功，请立即复制保存：</p>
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
                      我已保存，完成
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
                <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  还没有 API Key：点击右上角「新建 API Key」创建第一条调用凭据。
                </td>
              </tr>
            ) : (
              initialKeys.map((key) => (
                <tr key={key.id} className="border-b last:border-0 align-top">
                  <td className="px-4 py-3">
                    <span className="font-medium">{key.name}</span>
                  </td>
                  <td className="px-4 py-3">
                    <code className="rounded bg-muted px-2 py-1 text-xs">{key.keyPreview}</code>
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
                  <td className="px-4 py-3">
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
              ))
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
          <li>停用的 Key 立即失效；删除后不可恢复（调用方需重新申领新 Key）。</li>
        </ul>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
          <KeyRound className="h-3.5 w-3.5" />
          库内只存 SHA-256 哈希，泄漏数据库不会泄漏 Key 本身。
        </p>
      </div>
    </div>
  );
}
