/**
 * 外部发布 API Key（v4.0.3，api_keys 表）：
 * 「API Key 管理」页创建/停用/删除 Key；`/api/external/ads/publish` 等
 * 外部接口用 `Authorization: Bearer <apikey>` 鉴权。
 *
 * 安全约定（与 admin_sessions 同模式）：
 * - 完整 Key 仅在创建时返回一次（`tgak-` + 48 位随机字母数字），库内只存
 *   SHA-256 十六进制哈希 + 展示用前缀/后缀 —— 泄漏库不泄漏 Key；
 * - 鉴权按哈希查行：命中 + enabled 才放行，并回写 last_used_at；
 * - 生成使用跨形态加密随机（utils/crypto generateVerificationToken）。
 */
import { generateVerificationToken, sha256Hex } from "@/utils/crypto";
import {
  createApiKeyRecord,
  getApiKeyByHash,
  touchApiKeyUsed,
  type ApiKeyRow,
} from "@/database/operations";
import { readBearerToken } from "@/services/verify-codes";

export const API_KEY_DISPLAY_PREFIX = "tgak-";

/** 生成完整 API Key（仅创建时产出一次；此函数之外不落任何明文） */
export function generateApiKey(): string {
  return `${API_KEY_DISPLAY_PREFIX}${generateVerificationToken(48)}`;
}

export async function hashApiKey(key: string): Promise<string> {
  return sha256Hex(key);
}

export interface CreatedApiKey {
  row: ApiKeyRow;
  /** 完整 Key（仅本次返回；关闭弹窗后无法再次查看） */
  key: string;
}

/** 创建 API Key：生成明文 → 哈希落库 → 一次性返回明文 */
export async function createApiKey(name: string): Promise<CreatedApiKey | null> {
  const key = generateApiKey();
  const keyHash = await hashApiKey(key);
  const row = await createApiKeyRecord({
    name,
    keyHash,
    keyPrefix: key.slice(0, 12),
    keySuffix: key.slice(-4),
  });
  if (!row) return null;
  return { row, key };
}

export interface ApiKeyAuthResult {
  ok: boolean;
  key?: ApiKeyRow;
  error?: string;
}

/**
 * 外部接口 Bearer apikey 鉴权：
 * 401 语义 —— 缺少/无效/已停用 Key 均拒绝（错误文案区分三种情况）。
 */
export async function verifyApiKeyBearer(request: Request): Promise<ApiKeyAuthResult> {
  const token = readBearerToken(request);
  if (!token) {
    return { ok: false, error: "缺少 Authorization: Bearer <apikey> 请求头" };
  }
  const keyHash = await hashApiKey(token);
  const row = await getApiKeyByHash(keyHash);
  if (!row) {
    return { ok: false, error: "API Key 无效" };
  }
  if (!row.enabled) {
    return { ok: false, error: "API Key 已停用" };
  }
  await touchApiKeyUsed(row.id);
  return { ok: true, key: row };
}
