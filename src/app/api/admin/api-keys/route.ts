import { NextResponse } from "next/server";
import {
  deleteApiKey,
  listApiKeys,
  getApiKey,
  setApiKeyEnabled,
  type ApiKeyRow,
} from "@/database/operations";
import { getCurrentAdmin, hasPermission, logOperation } from "@/lib/auth";
import { createApiKey } from "@/services/api-keys";

/**
 * API Key 管理（v4.0.3 建立管理后台登录态鉴权；v4.0.5 完整 Key 回传）：
 * - GET    /api/admin/api-keys        列出全部 Key（apikeys:view）
 * - POST   /api/admin/api-keys        创建 Key（apikeys:manage）——完整 Key 随库存储，可随时再查看
 * - PATCH  /api/admin/api-keys        启用/停用（apikeys:manage）{ id, enabled }
 * - DELETE /api/admin/api-keys?id=    删除（apikeys:manage）
 * 响应不回传 key_hash（库内哈希仅供鉴权比对，不进浏览器）；
 * key_plain 仅在有 apikeys:view/manage 权限的登录会话下返回（完整显示 + 复制用）。
 */

interface SafeApiKeyView {
  id: string;
  name: string;
  keyPlain: string | null;
  keyPrefix: string;
  keySuffix: string;
  enabled: boolean;
  lastUsedAt: string | null;
  createdTime: string;
}

function toSafeView(row: ApiKeyRow): SafeApiKeyView {
  return {
    id: String(row.id),
    name: row.name,
    keyPlain: row.keyPlain,
    keyPrefix: row.keyPrefix,
    keySuffix: row.keySuffix,
    enabled: row.enabled,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdTime: row.createdTime.toISOString(),
  };
}

export async function GET(): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin || !hasPermission(admin, "apikeys:view")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 401 });
  }
  const rows = await listApiKeys();
  return NextResponse.json({ ok: true, keys: rows.map(toSafeView) });
}

export async function POST(request: Request): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin || !hasPermission(admin, "apikeys:manage")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 401 });
  }
  let payload: { name?: string };
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON" }, { status: 400 });
  }
  const name = String(payload.name ?? "").trim();
  if (!name) {
    return NextResponse.json({ ok: false, error: "请填写 Key 名称" }, { status: 400 });
  }
  if (name.length > 60) {
    return NextResponse.json({ ok: false, error: "Key 名称不能超过 60 字" }, { status: 400 });
  }
  const created = await createApiKey(name);
  if (!created) {
    return NextResponse.json({ ok: false, error: "创建失败" }, { status: 500 });
  }
  await logOperation(admin, {
    action: "创建 API Key",
    target: name,
    detail: `API Key #${String(created.row.id)}（${created.row.keyPrefix}…${created.row.keySuffix}）`,
  });
  return NextResponse.json({
    ok: true,
    key: created.key,
    row: toSafeView(created.row),
  });
}

export async function PATCH(request: Request): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin || !hasPermission(admin, "apikeys:manage")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 401 });
  }
  let payload: { id?: string; enabled?: boolean };
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON" }, { status: 400 });
  }
  const idRaw = String(payload.id ?? "").trim();
  if (!/^\d+$/.test(idRaw) || typeof payload.enabled !== "boolean") {
    return NextResponse.json({ ok: false, error: "参数不合法（id + enabled）" }, { status: 400 });
  }
  const row = await getApiKey(BigInt(idRaw));
  if (!row) {
    return NextResponse.json({ ok: false, error: "API Key 不存在" }, { status: 404 });
  }
  await setApiKeyEnabled(row.id, payload.enabled);
  await logOperation(admin, {
    action: payload.enabled ? "启用 API Key" : "停用 API Key",
    target: row.name,
    detail: `API Key #${idRaw}（${row.keyPrefix}…${row.keySuffix}）`,
  });
  return NextResponse.json({ ok: true, row: { ...toSafeView(row), enabled: payload.enabled } });
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin || !hasPermission(admin, "apikeys:manage")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 401 });
  }
  const idRaw = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^\d+$/.test(idRaw)) {
    return NextResponse.json({ ok: false, error: "参数不合法（id）" }, { status: 400 });
  }
  const row = await getApiKey(BigInt(idRaw));
  if (!row) {
    return NextResponse.json({ ok: false, error: "API Key 不存在" }, { status: 404 });
  }
  await deleteApiKey(row.id);
  await logOperation(admin, {
    action: "删除 API Key",
    target: row.name,
    detail: `API Key #${idRaw}（${row.keyPrefix}…${row.keySuffix}）`,
  });
  return NextResponse.json({ ok: true });
}
