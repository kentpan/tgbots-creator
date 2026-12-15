/**
 * 外部发布 API Key（v4.0.3 起 api_keys 表，v4.0.5 增强）：
 * 「API Key 管理」页创建/停用/删除 Key；`/api/external/ads/publish` 等
 * 外部接口用 `Authorization: Bearer <apikey>` 鉴权。
 *
 * 存储约定（v4.0.5，按用户要求调整）：
 * - 完整 Key（`tgak-` + 48 位随机字母数字）随 key_plain 列存库，管理后台支持
 *   随时「完整显示 + 复制」（列表默认脱敏）；鉴权仍按 SHA-256 哈希比对不变；
 * - v4.0.3/4.0.3~4.0.4 旧 Key 无 key_plain（NULL），管理页相应按钮禁用并提示；
 * - 鉴权命中 + enabled 才放行，并回写 last_used_at；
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

/** 生成完整 API Key（v4.0.5 起随 key_plain 存库，支持随时完整显示/复制） */
export function generateApiKey(): string {
  return `${API_KEY_DISPLAY_PREFIX}${generateVerificationToken(48)}`;
}

export async function hashApiKey(key: string): Promise<string> {
  return sha256Hex(key);
}

export interface CreatedApiKey {
  row: ApiKeyRow;
  /** 完整 Key（同时已随库存储，可随时在管理页查看/复制） */
  key: string;
}

/** 创建 API Key：生成明文 → 哈希 + 明文落库 → 返回明文（管理页可随时再查看） */
export async function createApiKey(name: string): Promise<CreatedApiKey | null> {
  const key = generateApiKey();
  const keyHash = await hashApiKey(key);
  const row = await createApiKeyRecord({
    name,
    keyHash,
    keyPlain: key,
    keyPrefix: key.slice(0, 12),
    keySuffix: key.slice(-4),
  });
  if (!row) return null;
  return { row, key };
}

/** 从请求头提取调用方 IP（x-forwarded-for 首段 / cf-connecting-ip / x-real-ip） */
export function extractClientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp;
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp;
  return null;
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
