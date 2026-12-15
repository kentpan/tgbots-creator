import {
  getApiKeyCallStatsMap,
  listApiKeys,
  listRecentApiKeyCalls,
} from "@/database/operations";
import { requirePermission } from "@/lib/auth";
import { formatBeijingDateTimeMinute } from "@/utils/datetime";
import { ApiKeysClient, type ApiKeyViewItem } from "./api-keys-client";

export const dynamic = "force-dynamic";

/**
 * v4.0.3 API Key 管理页（菜单「API Key 管理」，位于系统设置之后）：
 * 管理外部发布接口（POST /api/external/ads/publish，Bearer apikey 鉴权）的
 * 调用凭据。v4.0.5：完整 Key 随库存储，列表默认脱敏、支持随时完整显示 + 复制；
 * 行点击展开该 Key 的调用统计（成功/失败次数、响应时长、调用方 IP）与最近调用明细。
 */
export default async function ApiKeysPage() {
  await requirePermission("apikeys:view");
  const rows = await listApiKeys();
  const statsMap = await getApiKeyCallStatsMap();
  const keys: ApiKeyViewItem[] = await Promise.all(
    rows.map(async (row) => {
      const stats = statsMap.get(String(row.id)) ?? null;
      const recentCalls = await listRecentApiKeyCalls(row.id, 10);
      return {
        id: String(row.id),
        name: row.name,
        keyPreview: `${row.keyPrefix}…${row.keySuffix}`,
        keyPlain: row.keyPlain,
        enabled: row.enabled,
        lastUsedText: row.lastUsedAt ? formatBeijingDateTimeMinute(row.lastUsedAt) : null,
        createdText: formatBeijingDateTimeMinute(row.createdTime),
        stats: stats
          ? {
              total: stats.total,
              successCount: stats.successCount,
              failedCount: stats.failedCount,
              avgLatencyMs: stats.avgLatencyMs,
              lastLatencyMs: stats.lastLatencyMs,
              lastIp: stats.lastIp,
              lastCallText: stats.lastCallAt ? formatBeijingDateTimeMinute(stats.lastCallAt) : null,
            }
          : null,
        recentCalls: recentCalls.map((call) => ({
          success: call.success,
          statusCode: call.statusCode,
          latencyMs: call.latencyMs,
          ip: call.ip,
          detail: call.detail,
          timeText: formatBeijingDateTimeMinute(call.createdTime),
        })),
      };
    }),
  );
  return <ApiKeysClient initialKeys={keys} />;
}
