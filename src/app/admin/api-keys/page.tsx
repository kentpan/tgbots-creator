import { listApiKeys } from "@/database/operations";
import { requirePermission } from "@/lib/auth";
import { formatBeijingDateTimeMinute } from "@/utils/datetime";
import { ApiKeysClient, type ApiKeyViewItem } from "./api-keys-client";

export const dynamic = "force-dynamic";

/**
 * v4.0.3 API Key 管理页（菜单「API Key 管理」，位于系统设置之后）：
 * 管理外部发布接口（POST /api/external/ads/publish，Bearer apikey 鉴权）的
 * 调用凭据。完整 Key 仅创建时展示一次，库内只存 SHA-256 哈希。
 */
export default async function ApiKeysPage() {
  await requirePermission("apikeys:view");
  const rows = await listApiKeys();
  const keys: ApiKeyViewItem[] = rows.map((row) => ({
    id: String(row.id),
    name: row.name,
    keyPreview: `${row.keyPrefix}…${row.keySuffix}`,
    enabled: row.enabled,
    lastUsedText: row.lastUsedAt ? formatBeijingDateTimeMinute(row.lastUsedAt) : null,
    createdText: formatBeijingDateTimeMinute(row.createdTime),
  }));
  return <ApiKeysClient initialKeys={keys} />;
}
